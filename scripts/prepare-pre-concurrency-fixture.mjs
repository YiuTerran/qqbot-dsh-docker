import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const root = process.argv[2];
if (!root) throw new Error('usage: prepare-pre-concurrency-fixture.mjs <dsh-qqbot-dist-directory>');
const helper = '/opt/qqbot-defaults/qqbot-concurrency.mjs';
const thinkingOnly = process.argv[3] === 'thinking-only';
const directOnly = process.argv[3] === 'direct-only';
const logOnly = process.argv[3] === 'log-only';
const mentionOnly = process.argv[3] === 'mention-only';
const timeoutStatusOnly = process.argv[3] === 'timeout-status-only';

function replaceOnce(source, before, after, label) {
    const parts = source.split(before);
    if (parts.length !== 2) throw new Error('pre-concurrency fixture expected one ' + label);
    return parts[0] + after + parts[1];
}

async function edit(file, operation) {
    const path = join(root, file);
    await writeFile(path, operation(await readFile(path, 'utf8')));
}

// Reverse the newer image-source layer before restoring any historical layout.
// This preserves the old fixture bodies instead of teaching them new runtime code.
for (const [file, marker, replacements] of [
    ['gateway/middleware-setup.js', '// Chat-only reusable image sources v1.', [
        ["import { createImageSourceMiddleware } from '/opt/qqbot-defaults/qqbot-image-sources.mjs';\n", ''],
        ['    // Chat-only reusable image sources v1.\n    bot.use(createImageSourceMiddleware({ appId: config.appId }));\n', ''],
    ]],
    ['session/session-manager.js', '// Chat-only image source reset v1.', [
        ["import { imageSources } from '/opt/qqbot-defaults/qqbot-image-sources.mjs';\n", ''],
        ['            // Chat-only image source reset v1.\n', ''],
        ['            imageSources.clearPeer({ appId: this.config.appId, scope, peerId, ownerId: peerId });\n', ''],
        ['        imageSources.clearPeer({ appId: this.config.appId, scope, peerId, ownerId: peerId });\n', ''],
    ]],
    ['transport/outbound.js', '// Chat-only image handle redaction v1.', [
        ["import { redactImageSourceHandles } from '/opt/qqbot-defaults/qqbot-image-sources.mjs';\n", ''],
        ['        // Chat-only image handle redaction v1.\n        text = redactImageSourceHandles(text);\n', ''],
    ]],
    ['transport/outbound-buffer.js', '// Chat-only streaming image handle redaction v1.', [
        ["import { createImageSourceRedactor, redactImageSourceHandles } from '/opt/qqbot-defaults/qqbot-image-sources.mjs';\n", ''],
        ['    // Chat-only streaming image handle redaction v1.\n    sourceRedactor = createImageSourceRedactor();\n', ''],
        ['this.writer?.append(this.sourceRedactor.push(text));', 'this.writer?.append(text);'],
        ['                    this.writer.append(this.sourceRedactor.finish());\n', ''],
        ['chunkMarkdownText(redactImageSourceHandles(this.buffer), this.limit)', 'chunkMarkdownText(this.buffer, this.limit)'],
    ]],
]) {
    await edit(file, source => {
        if (!source.includes(marker)) return source;
        for (const [before, after] of replacements) source = replaceOnce(source, before, after, 'image-source ' + file);
        return source;
    });
}
if (process.argv[3] === 'image-sources-only') process.exit(0);

function revertDeepSeekTimeoutNotices(source) {
    const marker = '// Chat-only DeepSeek timeout status notices v1.';
    const newImport = "import { classifyProviderFailure, formatProviderFailure, formatToolFailure, resolveProviderFailureNotice } from '/opt/qqbot-defaults/qqbot-provider-errors.mjs';";
    const oldImport = "import { formatProviderFailure, formatToolFailure } from '/opt/qqbot-defaults/qqbot-provider-errors.mjs';";
    if (!source.includes(marker)) {
        if (source.includes('timeoutNoticeTurns') || source.includes('resolveProviderFailureNotice')
            || source.includes("classifyProviderFailure(failure) === 'timeout'")) {
            throw new Error('pre-concurrency fixture found a partial DeepSeek timeout status migration');
        }
        return source;
    }
    source = replaceOnce(source, newImport, oldImport, 'timeout status provider import');
    source = replaceOnce(source,
        '    toolFailureTurns = new WeakMap();\n    // Chat-only DeepSeek timeout status notices v1.\n    timeoutNoticeTurns = new WeakMap();',
        '    toolFailureTurns = new WeakMap();', 'timeout status turn state');
    source = replaceOnce(source,
        '            this.toolFailureTurns.delete(startRecord);\n            this.timeoutNoticeTurns.delete(startRecord);',
        '            this.toolFailureTurns.delete(startRecord);', 'timeout status accepted turn start');
    source = replaceOnce(source,
        "    onTurnEnd(sessionId, record, event, turnId, originRecord = record) {\n        this.streamAttempts.delete(sessionId);\n        if (event.reason?.kind === 'cancelled') this.timeoutNoticeTurns.delete(originRecord);",
        '    onTurnEnd(sessionId, record, event, turnId, originRecord = record) {\n        this.streamAttempts.delete(sessionId);', 'timeout status turn cancellation');
    source = replaceOnce(source, [
        "            if (classifyProviderFailure(failure) === 'timeout') {",
        '                const existingTimeoutNotice = this.timeoutNoticeTurns.get(originRecord);',
        '                const duplicateTimeout = Number.isSafeInteger(turnId) && turnId > 0',
        '                    && existingTimeoutNotice?.sessionId === sessionId',
        '                    && existingTimeoutNotice?.agent === originRecord.agent',
        '                    && Object.is(existingTimeoutNotice?.turnId, turnId);',
        '                if (!duplicateTimeout) {',
        '                    const timeoutNotice = { record: originRecord, sessionId, agent: originRecord.agent, turnId };',
        '                    this.timeoutNoticeTurns.set(originRecord, timeoutNotice);',
        '                    enqueueMergeBatchSend(originRecord, async () => {',
        '                        const notice = await resolveProviderFailureNotice(failure);',
        '                        if (this.timeoutNoticeTurns.get(originRecord) !== timeoutNotice',
        '                            || timeoutNotice.record !== originRecord',
        '                            || this.manager.findBySessionId(sessionId) !== originRecord',
        '                            || originRecord.agent !== timeoutNotice.agent',
        '                            || originRecord.sessionId !== sessionId',
        '                            || record.agent !== timeoutNotice.agent',
        '                            || record.sessionId !== sessionId) return;',
        "                        return this.send(record, notice, 'sendTurnEndError');",
        '                    });',
        '                }',
        '            }',
        "            else enqueueMergeBatchSend(originRecord, () => this.send(record, formatProviderFailure(failure), 'sendTurnEndError'));",
    ].join('\n'),
    "            enqueueMergeBatchSend(originRecord, () => this.send(record, formatProviderFailure(failure), 'sendTurnEndError'));",
    'timeout status async notice branch');
    return source;
}

// Strip the newest layer before constructing any historical fixture.
await edit('gateway/bootstrap.js', (source) => source
    .replace('    // Chat-only capability registry v1.\n    const capabilities = installChatPolicy(ctx);', '    installChatPolicy(ctx);')
    .replace("    manager.qqbotCapabilities = capabilities;\n    manager.qqbotCapabilitySnapshot = () => capabilities.getSnapshot({\n        toolSchemas: ctx.get('tools')?.getAll?.() ?? [],\n        requestContext: { view: 'deployment' },\n    }).snapshot;\n", '')
    .replace('    capabilities.setOnebotProvider(() => onebotService.capabilityState());\n', '')
    .replace("    capabilities.setConfigured('vision', config.vision.enabled ? 'enabled' : 'disabled');\n    capabilities.setConfigured('questions', 'enabled');\n    capabilities.setConfigured('asset_images', 'enabled');\n", ''));
await edit('transport/inbound.js', (source) => source.replace(
    '        // Chat-only capability admission v1.\n        const onebotToolAvailable = manager.qqbotCapabilities?.isOnebotAvailable() ?? isOnebotToolAvailable();',
    '        const onebotToolAvailable = isOnebotToolAvailable();'));
await edit('commands/status.js', (source) => source
    .replace("import { createCapabilityRegistry, renderCapabilityStatus } from '/opt/qqbot-defaults/qqbot-capabilities.mjs';\n", '')
    .replace("            // Chat-only capability status v1.\n            const snapshot = manager.qqbotCapabilitySnapshot?.() ?? createCapabilityRegistry().getSnapshot({ requestContext: { view: 'deployment' } }).snapshot;\n            const capabilityText = renderCapabilityStatus(snapshot);\n", '')
    .replace("return ['当前无活跃会话', capabilityText].join('\\n\\n');", "return '当前无活跃会话';")
    .replace("\n                '',\n                capabilityText,", ''));
if (process.argv[3] === 'capabilities-only') {
    process.stdout.write('Prepared pre-capability adapter fixture.\n');
    process.exit(0);
}

if (timeoutStatusOnly) {
    await edit('transport/outbound.js', revertDeepSeekTimeoutNotices);
    process.stdout.write('Prepared v0.14.2 outbound fixture without DeepSeek timeout status notices.\n');
    process.exit(0);
}

await edit('gateway/middleware-setup.js', (source) => {
    const marker = '    // Chat-only current-event self mention text normalization v1.\n';
    const importLine = "import { normalizeOwnMentionText } from '/opt/qqbot-defaults/qqbot-mention-text.mjs';\n";
    const transform = '        transform: (content, ctx) => normalizeOwnMentionText(content, ctx.message, config.appId).trim(),\n';
    const stripSetting = '        stripBotMention: false,\n';
    if (!source.includes(marker)) {
        if (source.includes(importLine) || source.includes(transform) || source.includes(stripSetting)) {
            throw new Error('pre-concurrency fixture found partial self mention normalization');
        }
        return source;
    }
    source = replaceOnce(source, importLine, '', 'self mention normalization import');
    return replaceOnce(source, [
        marker.trimEnd(),
        '    bot.use(contentSanitizer({',
        '        stripBotMention: false,',
        '        parseFaceTags: true,',
        transform.trimEnd(),
        '    }));',
    ].join('\n'), [
        '    bot.use(contentSanitizer({',
        '        parseFaceTags: true,',
        '    }));',
    ].join('\n'), 'self mention normalization middleware');
});

if (mentionOnly) {
    process.stdout.write('Prepared pre-self-mention-normalization adapter fixture.\n');
    process.exit(0);
}

if (!logOnly) {
    await edit('transport/inbound.js', (source) => {
        if (source.includes('// Chat-only OneBot auth diagnostics v1.')) {
            source = replaceOnce(source,
                "import { renderCurrentLogSourceDiagnostics } from '/opt/qqbot-defaults/qqbot-onebot-scope.mjs';\n",
                '', 'current log diagnostics import');
            source = replaceOnce(source,
                '        const currentLogDiagnosticMetadata = renderCurrentLogSourceDiagnostics(getMergedGenerationRequests(ctx), { appId: config.appId, logger, toolAvailable: onebotToolAvailable });\n        // Chat-only OneBot auth diagnostics v1.\n',
                '', 'current log diagnostics binding');
            source = replaceOnce(source,
                "const requestBody = [documentBody, deferredImagePromptMetadata, generationMetadata, onebotMetadata, currentLogDiagnosticMetadata, onebotFallbackMetadata].filter(Boolean).join('\\n\\n');",
                "const requestBody = [documentBody, deferredImagePromptMetadata, generationMetadata, onebotMetadata, onebotFallbackMetadata].filter(Boolean).join('\\n\\n');",
                'current log diagnostics request body');
            source = replaceOnce(source,
                '        const onebotToolAvailable = isOnebotToolAvailable();\n        if (onebotToolAvailable) onebotTurn = beginOnebotTurn(',
                '        if (isOnebotToolAvailable()) onebotTurn = beginOnebotTurn(',
                'OneBot availability snapshot');
        }
        if (!source.includes('// Chat-only OneBot direct fallback v1.')) return source;
        source = replaceOnce(source, "import { renderOnebotDirectFallbackMetadata } from '/opt/qqbot-defaults/qqbot-onebot-scope.mjs';\n", '', 'direct fallback import');
        source = replaceOnce(source, '        // Chat-only OneBot direct fallback v1.\n        const onebotFallbackMetadata = renderOnebotDirectFallbackMetadata(getMergedGenerationRequests(ctx));\n', '', 'direct fallback binding');
        return replaceOnce(source, 'generationMetadata, onebotMetadata, onebotFallbackMetadata]', 'generationMetadata, onebotMetadata]', 'direct fallback body');
    });
    await edit('middleware/question-answer.js', (source) => {
        if (!source.includes('// Chat-only OneBot fallback question bypass v1.')) return source;
        source = replaceOnce(source, "import { getOnebotDirectFallback } from '/opt/qqbot-defaults/qqbot-onebot-scope.mjs';\n", '', 'direct fallback question import');
        return replaceOnce(source, '        // Chat-only OneBot fallback question bypass v1.\n        if (getOnebotDirectFallback(ctx)) return await next();\n', '', 'direct fallback question guard');
    });
}

if (!thinkingOnly) {
    await edit('gateway/bootstrap.js', (source) => {
        source = source.replace('    // Chat-only native OneBot delivery integration v1.\n', '');
        source = replaceOnce(source,
            "import { attachOnebotDeliveryObserver } from '/opt/qqbot-defaults/qqbot-onebot-log.mjs';\n",
            '', 'log delivery observer import');
        source = replaceOnce(source,
            '    let onebotService;\n    let generationSender;\n    let detachOnebotDeliveryObserver;\n    const replyLimiter = new ReplyLimiter({ limit: 4 });',
            '    const replyLimiter = new ReplyLimiter({ limit: 4 });', 'log delivery declarations');
        source = replaceOnce(source, '    // Chat-only QQ delivery logging v1.\n', '', 'log delivery marker');
        source = replaceOnce(source, [
            '    generationSender = createGenerationSender({',
            '        bot,',
            '        replyLimiter,',
            '        sdk: { MediaApi, MessageApi },',
            '        credentials: { appId: config.appId, clientSecret: config.appSecret },',
            '        sendResolvedMarkdown,',
            '        logger,',
            '        onDelivery: (event) => onebotService?.observeGenerationDelivery(event),',
            '    });',
            '    registerGenerationTools(ctx, {',
            '        sender: generationSender,',
        ].join('\n'), [
            '    registerGenerationTools(ctx, {',
            '        sender: createGenerationSender({',
            '            bot,',
            '            replyLimiter,',
            '            sdk: { MediaApi, MessageApi },',
            '            credentials: { appId: config.appId, clientSecret: config.appSecret },',
            '            sendResolvedMarkdown,',
            '            logger,',
            '        }),',
        ].join('\n'), 'generation sender binding');
        source = replaceOnce(source,
            '    onebotService = registerOnebotCommandTool(ctx, {',
            '    const onebotService = registerOnebotCommandTool(ctx, {', 'OneBot service declaration');
        source = replaceOnce(source,
            '        sendArtifactFile: (...args) => generationSender?.sendArtifactFile?.(...args),\n',
            '', 'artifact sender binding');
        source = replaceOnce(source,
            '    detachOnebotDeliveryObserver = attachOnebotDeliveryObserver(bot, onebotService);\n',
            '', 'log delivery attachment');
        source = replaceOnce(source,
            '    setupMiddlewares(bot, config, manager, logger, sender, directRouter, onebotService);',
            '    setupMiddlewares(bot, config, manager, logger, sender, directRouter);', 'log capture service binding');
        return replaceOnce(source,
            '            detachOnebotDeliveryObserver();\n', '', 'log observer shutdown');
    });
    await edit('gateway/middleware-setup.js', (source) => {
        source = replaceOnce(source,
            "import { createOnebotLogCaptureMiddleware } from '/opt/qqbot-defaults/qqbot-onebot-log.mjs';\n",
            '', 'log capture import');
        source = replaceOnce(source,
            'export function setupMiddlewares(bot, config, manager, logger, sender, directRouter, onebotService) {',
            'export function setupMiddlewares(bot, config, manager, logger, sender, directRouter) {', 'log capture signature');
        return replaceOnce(source,
            '    // Chat-only OneBot log capture after access policy v1.\n    bot.use(createOnebotLogCaptureMiddleware(onebotService));\n',
            '', 'log capture middleware');
    });
}

if (logOnly) {
    console.log('Prepared released pre-delivery integration layout with direct-router markers retained.');
    process.exit(0);
}

if (!thinkingOnly) {
    await edit('gateway/bootstrap.js', (source) => {
        const directImport = "import { createOnebotDirectRouter } from '/opt/qqbot-defaults/qqbot-onebot-direct.mjs';\n";
        const directBlock = [
            '    // Chat-only native OneBot command v1.',
            '    const onebotService = registerOnebotCommandTool(ctx, {',
            '        appId: config.appId,',
            '        bot,',
            '        messagePath,',
            '        logger,',
            '        onAvailability: setOnebotToolAvailable,',
            '    });',
            '    // Chat-only native OneBot direct router v1.',
            '    const directRouter = createOnebotDirectRouter({',
            '        service: onebotService,',
            '        appId: config.appId,',
            '        sender,',
            '        env: process.env,',
            '        logger,',
            '    });',
            '    setupMiddlewares(bot, config, manager, logger, sender, directRouter);',
        ].join('\n');
        const serviceRegistration = [
            '    // Chat-only native OneBot command v1.',
            '    const onebotService = registerOnebotCommandTool(ctx, {',
            '        appId: config.appId,',
            '        bot,',
            '        messagePath,',
            '        logger,',
            '        onAvailability: setOnebotToolAvailable,',
            '    });',
        ].join('\n');
        if (!source.includes('// Chat-only native OneBot direct router v1.')) {
            if (source.includes('directRouter') || source.includes(directImport.trim()))
                throw new Error('pre-concurrency fixture found a partial direct router bootstrap');
            return source;
        }
        source = replaceOnce(source, directBlock,
            '    setupMiddlewares(bot, config, manager, logger, sender);', 'OneBot direct router bootstrap block');
        source = replaceOnce(source, directImport, '', 'OneBot direct router import');
        source = replaceOnce(source,
            '            await directRouter.stop();\n            await onebotService.stop();',
            '            await onebotService.stop();', 'OneBot direct router shutdown');
        source = replaceOnce(source, '    // ── 生命周期 ──',
            `${serviceRegistration}\n    // ── 生命周期 ──`, 'OneBot service legacy registration point');
        if (source.includes('directRouter')) throw new Error('pre-concurrency fixture left a direct router reference in bootstrap');
        return source;
    });

    await edit('gateway/middleware-setup.js', (source) => {
        const cancelBlock = [
            '    // Chat-only OneBot /new cancellation v1.',
            '    bot.use(async (ctx, next) => {',
            "        if (ctx.message.content?.trim() === '/new') await directRouter?.cancelConversation(ctx);",
            '        await next();',
            '    });',
        ].join('\n');
        const directBlock = [
            '    // Chat-only OneBot direct router middleware v1.',
            '    if (directRouter) bot.use(directRouter.middleware);',
        ].join('\n');
        const directSignature = 'export function setupMiddlewares(bot, config, manager, logger, sender, directRouter) {';
        if (!source.includes('// Chat-only OneBot direct router middleware v1.')) {
            if (source.includes('directRouter') || source.includes('// Chat-only OneBot /new cancellation v1.'))
                throw new Error('pre-concurrency fixture found a partial direct router middleware');
            return source;
        }
        source = replaceOnce(source, directBlock, '', 'OneBot direct router middleware');
        source = replaceOnce(source, cancelBlock, '', 'OneBot /new cancellation middleware');
        source = replaceOnce(source, directSignature,
            'export function setupMiddlewares(bot, config, manager, logger, sender) {', 'OneBot optional router signature');
        if (source.includes('directRouter')) throw new Error('pre-concurrency fixture left a direct router reference in middleware setup');
        return source;
    });
}

if (directOnly) {
    process.stdout.write('Prepared pre-OneBot-direct v10.2 adapter volume fixture.\n');
    process.exit(0);
}

await edit('gateway/middleware-setup.js', (source) => {
    const currentImport = `import { createMergeConcurrencyGuard, sendMergeQueueFullNotice, sendMergeThinkingNotice } from '${helper}';`;
    const oldImport = `import { createMergeConcurrencyGuard, sendMergeQueueFullNotice } from '${helper}';`;
    const thinkingBlock = [
        '        // Chat-only idle group thinking notice v1.',
        '        onStart: async (startedCtx) => {',
        '            await sendMergeThinkingNotice(sender, startedCtx);',
        '        },',
    ].join('\n') + '\n';
    if (source.includes('// Chat-only idle group thinking notice v1.')) {
        source = replaceOnce(source, thinkingBlock, '', 'idle thinking notice block');
        source = replaceOnce(source, currentImport, oldImport, 'thinking notice import');
    }
    else if (source.includes('sendMergeThinkingNotice') || source.includes('onStart:')) {
        throw new Error('pre-concurrency fixture found a partial idle thinking notice');
    }
    return source;
});

if (thinkingOnly) {
    process.stdout.write('Prepared pre-thinking adapter volume fixture.\n');
    process.exit(0);
}

// Restore the pre-recent-image vision layout before older upgrade fixtures
// reverse its v3/v2 layers. Reject incomplete new layers rather than making a
// synthetic legacy fixture that still imports a modern helper.
await edit('media/vision-tool.js', (source) => {
    const memoryMarker = '// Chat-only recent image bytes stay in memory v1.';
    if (source.includes(memoryMarker)) {
        const current = [
            memoryMarker,
            '            let text;',
            "            if (image.startsWith('qqbot-image:')) {",
            '                text = await withMemoryVisionImage(attachments, loaded, exec.signal, (ref) =>',
            '                    callVision(llm, vision, prompt ?? vision.defaultPrompt, ref, exec.signal));',
            '            }',
            '            else {',
            '                const ref = await attachments.saveImage({',
            '                    data: loaded.data,',
            '                    mediaType: loaded.mediaType,',
            '                    name: /^https?:\\/\\//i.test(image) ? undefined : basename(image),',
            '                });',
            '                text = await callVision(llm, vision, prompt ?? vision.defaultPrompt, ref, exec.signal);',
            '            }',
        ].join('\n');
        const previous = [
            '            const ref = await attachments.saveImage({',
            '                data: loaded.data,',
            '                mediaType: loaded.mediaType,',
            '                name: /^https?:\\/\\//i.test(image) ? undefined : basename(image),',
            '            });',
            '            const text = await callVision(llm, vision, prompt ?? vision.defaultPrompt, ref, exec.signal);',
        ].join('\n');
        source = replaceOnce(source, current, previous, 'recent-image memory vision branch');
        source = replaceOnce(source,
            "import { withMemoryVisionImage } from '/opt/qqbot-defaults/qqbot-memory-images.mjs';\n",
            '', 'memory vision helper import');
    }
    else if (source.includes('withMemoryVisionImage') || source.includes('qqbot-memory-images.mjs')) {
        throw new Error('pre-concurrency fixture found partial memory vision handling');
    }
    const bundledMarker = '// Chat-only image schema: fixed bundled Dayu image assets v5.';
    if (source.includes(bundledMarker)) {
        const current = [
            bundledMarker,
            "const DESCRIPTION = 'Inspect one image and return the text the user needs. The image must be either an absolute path '",
            "    + 'of a current or explicitly quoted QQ image inside the QQ media directory, a public HTTPS image URL, the exact '",
            "    + 'imageRef capability listed in recentImages for the matching original request, or an image asset inside the fixed '",
            "    + '/opt/qqbot-assets/dayu/ directory. Use bundled assets for character appearance checks or the bot self-portrait; '",
            "    + 'other local paths and non-HTTPS URLs are forbidden. Recent refs are only for explicit image analysis, OCR, image '",
            "    + 'content questions, or edits. Current and explicitly quoted images and user-provided URLs take priority; never fall '",
            "    + 'back to a recent image when the selected source fails. Ask which image to edit when multiple recent candidates are '",
            "    + 'ambiguous. Always pass an explicit `prompt` with a precise instruction instead of relying on the generic default.';",
        ].join('\n');
        const previous = [
            '// Chat-only image schema: current, quoted, public HTTPS, or recent QQ image references v4.',
            "const DESCRIPTION = 'Inspect one image and return the text the user needs. The image must be either an absolute path '",
            "    + 'of a current or explicitly quoted QQ image inside the QQ media directory, a public HTTPS image URL, or the exact '",
            "    + 'imageRef capability listed in recentImages for the matching original request. Recent refs are only for explicit '",
            "    + 'image analysis, OCR, image content questions, or edits. Other local paths and non-HTTPS URLs are forbidden. '",
            "    + 'Current and explicitly quoted images and user-provided URLs take priority; never fall back to a recent image when '",
            "    + 'the selected source fails. Ask which image to edit when multiple recent candidates are ambiguous. Always pass an '",
            "    + 'explicit `prompt` with a precise instruction instead of relying on the generic default.';",
        ].join('\n');
        source = replaceOnce(source, current, previous, 'bundled-asset vision schema');
        source = replaceOnce(source,
            "                    description: 'Current or explicitly quoted QQ image path, public HTTPS image URL, exact recentImages imageRef, or image asset inside /opt/qqbot-assets/dayu/.',",
            "                    description: 'Current or explicitly quoted QQ image path inside the QQ media directory, public HTTPS image URL, or exact recentImages imageRef for the matching original request.',",
            'bundled-asset vision parameter');
    }
    else if (source.includes('/opt/qqbot-assets/dayu/')) {
        throw new Error('pre-concurrency fixture found partial bundled-asset vision schema');
    }
    const marker = '// Chat-only image schema: current, quoted, public HTTPS, or recent QQ image references v4.';
    if (source.includes(marker)) {
        const current = [
            marker,
            "const DESCRIPTION = 'Inspect one image and return the text the user needs. The image must be either an absolute path '",
            "    + 'of a current or explicitly quoted QQ image inside the QQ media directory, a public HTTPS image URL, or the exact '",
            "    + 'imageRef capability listed in recentImages for the matching original request. Recent refs are only for explicit '",
            "    + 'image analysis, OCR, image content questions, or edits. Other local paths and non-HTTPS URLs are forbidden. '",
            "    + 'Current and explicitly quoted images and user-provided URLs take priority; never fall back to a recent image when '",
            "    + 'the selected source fails. Ask which image to edit when multiple recent candidates are ambiguous. Always pass an '",
            "    + 'explicit `prompt` with a precise instruction instead of relying on the generic default.';",
        ].join('\n');
        const previous = [
            '// Chat-only image schema: scoped QQ media paths or public HTTPS image URLs v3.',
            "const DESCRIPTION = 'Inspect one image and return the text the user needs. The image must be either an absolute path '",
            "    + 'of an image attached to or explicitly quoted in the current QQ message and stored inside the QQ media directory, '",
            "    + 'or a public HTTPS image URL. Other local paths, non-HTTPS URLs, and non-image files are forbidden. '",
            "    + 'Use this when the user references an image, or when a task needs OCR, chart/diagram reading, screenshot or UI analysis, '",
            "    + 'translation of image text, or photo understanding. Always pass an explicit `prompt` with a precise '",
            "    + 'instruction (e.g. \"transcribe all text\", \"extract the table as CSV\", \"translate the text into Chinese\") '",
            "    + 'instead of relying on the generic default.';",
        ].join('\n');
        source = replaceOnce(source, current, previous, 'recent-image vision schema');
        source = replaceOnce(source,
            "                    description: 'Current or explicitly quoted QQ image path inside the QQ media directory, public HTTPS image URL, or exact recentImages imageRef for the matching original request.',",
            "                    description: 'Absolute path of a current-message or explicitly quoted image inside the QQ media directory, or a public HTTPS image URL.',",
            'recent-image vision parameter');
    }
    else if (source.includes('recentImages') || source.includes('qqbot-image:')) {
        throw new Error('pre-concurrency fixture found partial recent-image vision schema');
    }
    return source;
});

// Reverse the newer generation layers before reproducing the historical
// concurrency layout. Thinking-only fixtures keep these current layers.
await edit('transport/inbound.js', (source) => {
    if (source.includes('// Chat-only deferred image prompt metadata v1.')) {
        source = replaceOnce(source,
            "import { renderDeferredImagePromptMetadata } from '/opt/qqbot-defaults/qqbot-pending-images.mjs';\n",
            '', 'deferred image prompt metadata import');
        source = replaceOnce(source,
            '    const deferredImagePromptMetadata = renderDeferredImagePromptMetadata(getMergedGenerationRequests(ctx));\n    // Chat-only deferred image prompt metadata v1.\n',
            '', 'deferred image prompt metadata binding');
        source = replaceOnce(source,
            "const requestBody = [documentBody, deferredImagePromptMetadata, generationMetadata, onebotMetadata].filter(Boolean).join('\\n\\n');",
            "const requestBody = [documentBody, generationMetadata, onebotMetadata].filter(Boolean).join('\\n\\n');",
            'deferred image prompt request body');
    }
    else if (source.includes('renderDeferredImagePromptMetadata') || source.includes('deferredImagePromptMetadata')) {
        throw new Error('pre-concurrency fixture found partial deferred image prompt metadata');
    }
    if (source.includes('// Chat-only OneBot provenance v1.')) {
        source = replaceOnce(source,
            "import { beginOnebotTurn, endOnebotTurn, renderOnebotRequestMetadata } from '/opt/qqbot-defaults/qqbot-onebot-scope.mjs';\n",
            '', 'OneBot scope import');
        source = replaceOnce(source,
            "import { setCurrentImages, clearCurrentImages, isOnebotToolAvailable } from '/opt/qqbot-defaults/qqbot-chat-policy.mjs';",
            "import { setCurrentImages, clearCurrentImages } from '/opt/qqbot-defaults/qqbot-chat-policy.mjs';",
            'OneBot availability import');
        source = replaceOnce(source,
            '    let documentTurn;\n    let generationTurn;\n    let onebotTurn;',
            '    let documentTurn;\n    let generationTurn;', 'OneBot turn declaration');
        source = replaceOnce(source, [
            '        // Chat-only OneBot provenance v1.',
            '        if (isOnebotToolAvailable()) onebotTurn = beginOnebotTurn(',
            '            chatOnlyAgent,',
            '            getMergedGenerationRequests(ctx),',
            '            { appId: config.appId, signal: ctx.signal, isCurrentRecord, record, documentScope: documentTurn },',
            '        );',
            "        const onebotMetadata = onebotTurn ? renderOnebotRequestMetadata(onebotTurn) : '';",
        ].join('\n') + '\n', '', 'OneBot request binding');
        source = replaceOnce(source,
            "        const requestBody = [documentBody, generationMetadata, onebotMetadata].filter(Boolean).join('\\n\\n');\n",
            "        const requestBody = [documentBody, generationMetadata].filter(Boolean).join('\\n\\n');\n",
            'OneBot request body');
        source = replaceOnce(source,
            '                // Chat-only OneBot scope cleanup v1.\n                if (onebotTurn) await endOnebotTurn(chatOnlyAgent, onebotTurn);\n',
            '', 'OneBot scope cleanup');
    }
    else if (source.includes('beginOnebotTurn') || source.includes('onebotMetadata')) {
        throw new Error('pre-concurrency fixture found partial OneBot provenance');
    }
    if (source.includes('// Chat-only lazy quoted image grants v1.')) {
        source = replaceOnce(source,
            '                // Chat-only lazy quoted image grants v1.\n                media: config.media,\n',
            '', 'lazy quote media configuration');
    }
    if (!source.includes('// Chat-only generation provenance v1.')) {
        if (source.includes('generationTurn') || source.includes('getMergedGenerationRequests'))
            throw new Error('pre-concurrency fixture found partial generation provenance');
        return source;
    }
    source = replaceOnce(source,
        "import { beginGenerationTurn, endGenerationTurn, renderGenerationRequestMetadata } from '/opt/qqbot-defaults/qqbot-generation-scope.mjs';\n",
        '', 'generation scope import');
    source = replaceOnce(source,
        `import { getMergedGenerationRequests, enqueueMergeBatchSend } from '${helper}';\n`,
        '', 'generation request import');
    source = replaceOnce(source, '    let documentTurn;\n    let generationTurn;',
        '    let documentTurn;', 'generation turn declaration');
    source = replaceOnce(source, [
        '        documentTurn = getDocumentTurn(chatOnlyAgent);',
        '        // Chat-only generation provenance v1.',
        '        generationTurn = beginGenerationTurn(',
        '            chatOnlyAgent,',
        '            getMergedGenerationRequests(ctx),',
        '            [...(mwState.downloadedFiles ?? []), ...(mwState.downloadedQuoteFiles ?? []), ...(mwState.downloadedGenerationQuoteFiles ?? [])],',
        '            {',
        '                documentScope: documentTurn,',
        '                signal: ctx.signal,',
        '                isCurrentRecord,',
        '                record,',
        '                enqueueSend: (operation) => enqueueMergeBatchSend(record, operation),',
        '            },',
        '        );',
        '        const generationMetadata = renderGenerationRequestMetadata(generationTurn);',
    ].join('\n'), '        documentTurn = getDocumentTurn(chatOnlyAgent);', 'generation scope binding');
    source = replaceOnce(source,
        "        const requestBody = [documentBody, generationMetadata].filter(Boolean).join('\\n\\n');\n",
        '', 'generation request body');
    source = replaceOnce(source, "const content = [{ type: 'text', text: requestBody }];",
        "const content = [{ type: 'text', text: documentBody }];", 'generation model content');
    source = replaceOnce(source,
        '        setCurrentImages(chatOnlyAgent, [...(mwState.downloadedFiles ?? []), ...(mwState.downloadedQuoteFiles ?? []), ...(mwState.downloadedGenerationQuoteFiles ?? [])], documentTurn);',
        '        setCurrentImages(chatOnlyAgent, [...(mwState.downloadedFiles ?? []), ...(mwState.downloadedQuoteFiles ?? [])], documentTurn);',
        'generation image grants');
    return replaceOnce(source, [
        '                // Chat-only generation cleanup v1.',
        '                if (generationTurn) await endGenerationTurn(chatOnlyAgent, generationTurn);',
        '                if (documentTurn) await finishContentRiskRecovery(documentTurn);',
    ].join('\n'), '                if (documentTurn) await finishContentRiskRecovery(documentTurn);', 'generation cleanup');
});

await edit('transport/outbound.js', (source) => {
    source = revertDeepSeekTimeoutNotices(source);
    // Restore the pinned upstream transient method before removing batch policy.
    const streamStart = source.indexOf('    routeStreamFrame(agentId, delta) {');
    const streamEnd = source.indexOf('    /** 获取或创建', streamStart);
    if (streamStart < 0 || streamEnd < streamStart || !source.slice(streamStart, streamEnd).includes('// Chat-only batch-bound transient streams v1.'))
        throw new Error('pre-concurrency fixture expected current transient stream policy');
    source = source.slice(0, streamStart) + [
        "    routeStreamFrame(agentId, delta) {",
        "        if (delta.kind === 'attempt-start') {",
        "            this.streamAttempts.set(agentId, delta.attemptId);",
        "            this.buffers.get(agentId)?.reset();",
        "            return;",
        "        }",
        "        // text-delta：首帧未见 start 时自愈记录，迟到帧丢弃",
        "        const current = this.streamAttempts.get(agentId);",
        "        if (current === undefined) {",
        "            this.streamAttempts.set(agentId, delta.attemptId);",
        "        }",
        "        else if (current !== delta.attemptId) {",
        "            return;",
        "        }",
        "        const record = this.manager.findBySessionId(agentId);",
        "        if (record === undefined)",
        "            return;",
        "        this.appendChunk(agentId, record, delta.text);",
        "    }",
    ].join('\n') + '\n' + source.slice(streamEnd);
    source = replaceOnce(source, '        this.streamAttempts.delete(sessionId);\n', '', 'transient turn cleanup');
    if (source.includes('// Chat-only deferred tool failures v1.')) {
        source = replaceOnce(source,
            '    toolCalls = new Map();\n    // Chat-only deferred tool failures v1.\n    toolFailureTurns = new WeakMap();',
            '    toolCalls = new Map();', 'deferred failure state');
        source = replaceOnce(source,
            '            this.toolFailureTurns.delete(startRecord);\n            noteRecoveryTurnStart({ record: startRecord, sessionId, turnId: raw.data?.turn });',
            '            noteRecoveryTurnStart({ record: startRecord, sessionId, turnId: raw.data?.turn });', 'deferred failure turn start');
        source = replaceOnce(source,
            "            case 'assistant/chunk':\n                if (this.toolFailureTurns.get(record)?.toolFailed) this.toolFailureTurns.get(record).streamAfterFailure = true;\n                this.onChunk(sessionId, replyRecord, event);",
            "            case 'assistant/chunk':\n                this.onChunk(sessionId, replyRecord, event);", 'deferred failure stream');
        source = replaceOnce(source,
            "            case 'tool/call':\n                if (this.toolFailureTurns.get(record)?.toolFailed) this.toolFailureTurns.get(record).streamAfterFailure = false;\n                this.onToolCall(event);",
            "            case 'tool/call':\n                this.onToolCall(event);", 'deferred failure tool call');
        source = replaceOnce(source,
            "        const turn = this.toolFailureTurns.get(originRecord);\n        if (turn?.toolFailed) {\n            if (event.content.some((block) => block?.type === 'tool-call')) turn.streamAfterFailure = false;\n            else if (event.content.some((block) => block?.type === 'text' && typeof block.text === 'string' && block.text.trim())) turn.hasAnswer = true;\n        }\n        const buffer = this.buffers.get(sessionId);\n        if (buffer !== undefined && buffer.text.trim()) {",
            '        const buffer = this.buffers.get(sessionId);\n        if (buffer !== undefined && buffer.text.trim()) {', 'deferred failure message');
        source = replaceOnce(source,
            '            this.toolFailureTurns.set(originRecord, { toolFailed: true, hasAnswer: false, streamAfterFailure: false });',
            "            enqueueMergeBatchSend(originRecord, () => this.send(record, formatToolFailure(), 'sendToolResultError'));", 'deferred failure result');
        source = replaceOnce(source,
            '    onTurnEnd(sessionId, record, event, turnId, originRecord = record) {\n        const turn = this.toolFailureTurns.get(originRecord);\n        this.toolFailureTurns.delete(originRecord);\n        const buffer = this.buffers.get(sessionId);\n        const completedStreamAnswer = !!(turn?.streamAfterFailure && buffer?.text.trim());',
            '    onTurnEnd(sessionId, record, event, turnId, originRecord = record) {\n        const buffer = this.buffers.get(sessionId);', 'deferred failure turn end');
        source = replaceOnce(source,
            "        if (event.reason.kind === 'completed' && turn?.toolFailed && !turn.hasAnswer && !completedStreamAnswer)\n            enqueueMergeBatchSend(originRecord, () => this.send(record, formatToolFailure(), 'sendToolResultError'));\n        const failure = extractTurnError(event.reason);",
            '        const failure = extractTurnError(event.reason);', 'deferred failure completion');
    }
    else if (source.includes('toolFailureTurns')) throw new Error('pre-concurrency fixture found partial deferred failure routing');
    if (!source.includes('// Chat-only generation outbound v1.')) {
        if (source.includes('enqueueMergeBatchSend'))
            throw new Error('pre-concurrency fixture found partial generation outbound routing');
        return source;
    }
    source = replaceOnce(source,
        `import { captureMergeBatchReply, enqueueMergeBatchSend, noteMergeBatchTurnStart } from '${helper}';`,
        `import { captureMergeBatchReply, noteMergeBatchTurnStart, trackMergeBatchSend } from '${helper}';`,
        'generation outbound import');
    for (const indent of ['            ', '                ']) {
        source = replaceOnce(source, `\n${indent}enqueueMergeBatchSend(originRecord, () => buffer.flush());`,
            `\n${indent}trackMergeBatchSend(originRecord, buffer.flush());`, 'generation outbound flush at indent ' + indent.length);
    }
    source = replaceOnce(source, 'enqueueMergeBatchSend(originRecord, () => buffer.cancel());',
        'trackMergeBatchSend(originRecord, buffer.cancel());', 'generation outbound cancel');
    const sends = [
        "this.send(record, fullText, 'sendMarkdown')",
        "this.send(record, formatToolFailure(), 'sendToolResultError')",
        "this.send(record, text, 'sendToolResult')",
        "this.send(record, formatProviderFailure(failure), 'sendTurnEndError')",
        "this.send({ ...record, replyTarget: replyTarget ?? record.replyTarget }, text, 'sendContentRiskRecovery')",
    ];
    for (const send of sends) {
        source = replaceOnce(source, `enqueueMergeBatchSend(originRecord, () => ${send})`,
            `trackMergeBatchSend(originRecord, ${send})`, 'generation outbound send ' + send);
    }
    const canonicalGate = [
        '        // Chat-only generation outbound v1.',
        "        if (call.name === 'qqbot_generate_image' || call.name === 'qqbot_create_markdown') return;",
        '        if (!this.config.showToolResults)',
        '            return;',
    ].join('\n');
    const assetGate = [
        '        // Chat-only generation outbound v1.',
        "        if (call.name === 'qqbot_generate_image' || call.name === 'qqbot_create_markdown') return;",
        '        // Chat-only original asset outbound v1.',
        "        if (call.name === 'qqbot_send_asset_image') return;",
        '        if (!this.config.showToolResults)',
        '            return;',
    ].join('\n');
    if (source.includes('// Chat-only original asset outbound v1.')) {
        source = replaceOnce(source, assetGate, '        if (!this.config.showToolResults)\n            return;', 'original asset tool-result gate');
        return source;
    }
    return replaceOnce(source, canonicalGate, '        if (!this.config.showToolResults)\n            return;', 'generation tool-result gate');
});

await edit('middleware/attachment.js', (source) => {
    if (source.includes('// Chat-only lazy quoted images v1.')) {
        const start = source.indexOf('            // Chat-only quoted-image downloads v2.');
        const end = source.indexOf('\n        }\n        catch (err)', start);
        if (start < 0 || end < start) throw new Error('pre-concurrency fixture found partial lazy quote downloads');
        const originalQuote = [
            '            // Chat-only quoted-image downloads v2.',
            '            // 引用消息附件：转成 RawAttachment 结构复用下载（voice 由 downloadMediaAttachments 自动跳过）',
            '            const quoteAttachments = ctx.state.quote?.attachments;',
            '            if (quoteAttachments && quoteAttachments.length > 0) {',
            '                const rawQuote = quoteAttachments',
            '                    .filter(a => a.url)',
            '                    .map((a) => ({',
            "                    content_type: a.contentType ?? '',",
            "                    filename: a.filename ?? '',",
            '                    size: 0,',
            '                    url: a.url,',
            '                }));',
            '                const downloadedQuote = await downloadMediaAttachments(rawQuote, config.media, logger);',
            '                ctx.state.downloadedQuoteFiles = downloadedQuote;',
            '            }',
        ].join('\n');
        return source.slice(0, start) + originalQuote + source.slice(end);
    }
    const independentMarker = '            // Chat-only independent merged quote downloads v2.';
    if (source.includes(independentMarker)) {
        const start = source.indexOf(independentMarker);
        const lastLine = '                : [];';
        const end = source.indexOf(lastLine, start);
        if (end < start) throw new Error('pre-concurrency fixture found partial independent quote downloads');
        return replaceOnce(source, source.slice(start, end + lastLine.length) + '\n', '', 'independent quote downloads');
    }
    if (!source.includes('// Chat-only generation quote image downloads v1.')) {
        if (source.includes('downloadedGenerationQuoteFiles') || source.includes('generationQuoteAttachments'))
            throw new Error('pre-concurrency fixture found partial generation quote downloads');
        return source;
    }
    const oldQuoteAssignment = '                ctx.state.downloadedQuoteFiles = downloadedQuote;';
    return replaceOnce(source, [
        oldQuoteAssignment,
        '                // Chat-only generation quote image downloads v1.',
        '                const generationQuoteAttachments = ctx.state.qqbotGenerationQuoteAttachments ?? [];',
        "                const generationImageQuotes = generationQuoteAttachments.filter((a) => a.url && ['image/png', 'image/jpeg', 'image', 'application/octet-stream', ''].includes((a.content_type ?? a.contentType ?? '').toLowerCase()));",
        '                const rawGenerationQuote = generationImageQuotes.map((a) => ({',
        "                    content_type: a.content_type ?? a.contentType ?? '',",
        "                    filename: a.filename ?? '',",
        '                    size: a.size ?? 0,',
        '                    url: a.url,',
        '                }));',
        '                ctx.state.downloadedGenerationQuoteFiles = rawGenerationQuote.length > 0',
        '                    ? await downloadMediaAttachments(rawGenerationQuote, config.media, logger)',
        '                    : [];',
    ].join('\n'), oldQuoteAssignment, 'generation quote downloads');
});

await edit('transport/attachment.js', (source) => {
    const marker = '// Chat-only attachment source URL v2.';
    if (!source.includes(marker)) {
        if (source.includes('sourceUrl: att.url'))
            throw new Error('pre-concurrency fixture found partial generation attachment provenance');
        return source;
    }
    return replaceOnce(source, [
        '        // Chat-only attachment source URL v2.',
        '        results.push({ filename: att.filename, contentType, localPath, sourceUrl: att.url });',
    ].join('\n'), '        results.push({ filename: att.filename, contentType, localPath });', 'generation attachment provenance');
});

await edit('gateway/bootstrap.js', (source) => {
    source = replaceOnce(source, '    // Chat-only merge batch reply adapter v1.\n', '', 'bootstrap sender marker');
    return replaceOnce(source, '    setupMiddlewares(bot, config, manager, logger, sender);',
        '    setupMiddlewares(bot, config, manager, logger);', 'bootstrap sender injection');
});

await edit('gateway/middleware-setup.js', (source) => {
    source = replaceOnce(source,
        'import { createMergeConcurrencyGuard, sendMergeQueueFullNotice } from ' + "'" + helper + "';\n",
        '', 'merge guard import');
    source = replaceOnce(source, ', typingIndicator,', ', concurrencyGuard, typingIndicator,', 'native concurrency import');
    source = replaceOnce(source, [
        '    // Chat-only serialized merge guard v1.',
        '    bot.use(createMergeConcurrencyGuard({',
        '        maxQueue: config.maxQueue ?? 20,',
        '        maxProcessingMs: config.processingTimeoutMs,',
        '        onDrop: async (droppedCtx) => {',
        '            try {',
        '                await sendMergeQueueFullNotice(sender, droppedCtx);',
        '            }',
        '            catch {',
        "                logger.warn('[concurrency:merge] busy notice failed');",
        '            }',
        '        },',
        '    }));',
    ].join('\n'), [
        '    bot.use(concurrencyGuard({',
        "        strategy: 'merge',",
        '        maxQueue: config.maxQueue,',
        '        maxProcessingMs: config.processingTimeoutMs,',
        '    }));',
    ].join('\n'), 'serialized merge guard');
    return replaceOnce(source,
        'export function setupMiddlewares(bot, config, manager, logger, sender) {',
        'export function setupMiddlewares(bot, config, manager, logger) {', 'middleware setup signature');
});

await edit('transport/inbound.js', (source) => {
    source = replaceOnce(source,
        'import { beginMergeBatch, closeMergeBatch } from ' + "'" + helper + "';\n",
        '', 'merge batch import');
    source = replaceOnce(source, [
        '    const chatOnlyAgent = record.agent;',
        '    // Chat-only batch cancellation and reply binding v1.',
        '    const replyBatch = beginMergeBatch(record, replyTarget);',
        "    const isCurrentRecord = () => typeof manager.getSessionRecord === 'function' && manager.getSessionRecord(scope, peerId) === record;",
        '    const cancelCapturedAgent = () => {',
        '        if (record.agent !== chatOnlyAgent) return;',
        "        try { chatOnlyAgent.cancel({ kind: 'user' }); }",
        "        catch { logger.warn('inbound batch agent cancellation failed'); }",
        '    };',
        "    ctx.signal?.addEventListener('abort', cancelCapturedAgent, { once: true });",
        '    if (ctx.signal?.aborted) cancelCapturedAgent();',
    ].join('\n'), '    const chatOnlyAgent = record.agent;', 'inbound batch binding');
    source = replaceOnce(source, [
        '    let documentTurn;',
        '    try {',
        '        if (ctx.signal?.aborted) return;',
        '        if (!isCurrentRecord() || record.agent !== chatOnlyAgent) return;',
        '        const documentMetadata = beginDocumentTurn(chatOnlyAgent, msg, mwState.quote);',
    ].join('\n'), [
        '    let documentTurn;',
        '    try {',
        '        const documentMetadata = beginDocumentTurn(chatOnlyAgent, msg, mwState.quote);',
    ].join('\n'), 'inbound pre-followup guard');
    source = replaceOnce(source,
        '    if (ctx.signal?.aborted || !isCurrentRecord() || record.agent !== chatOnlyAgent) return;\n    chatOnlyAgent.followup(message);',
        '    chatOnlyAgent.followup(message);', 'inbound followup guard');
    source = replaceOnce(source, [
        '        try {',
        '            if (documentTurn) endDocumentTurn(chatOnlyAgent, documentTurn);',
        '        } finally {',
        '            // Chat-only safe batch finalization v1.',
        '            try {',
        '                if (documentTurn) await finishContentRiskRecovery(documentTurn);',
        '            } finally {',
        "                ctx.signal?.removeEventListener('abort', cancelCapturedAgent);",
        '                await closeMergeBatch(replyBatch);',
        '            }',
        '        }',
    ].join('\n'), [
        '        if (documentTurn) endDocumentTurn(chatOnlyAgent, documentTurn);',
        '        if (documentTurn) await finishContentRiskRecovery(documentTurn);',
    ].join('\n'), 'safe batch finalizer');
    return source;
});

await edit('transport/outbound.js', (source) => {
    source = replaceOnce(source,
        "import { captureMergeBatchReply, noteMergeBatchTurnStart, trackMergeBatchSend } from '" + helper + "';\n",
        '', 'outbound merge import');
    const routeStart = source.indexOf('    route(session, raw) {');
    const routeEnd = source.indexOf('    /** durable assistant/chunk 事件的流式增量（历史格式兼容保留，当前宿主不再生产该事件） */', routeStart);
    if (routeStart < 0 || routeEnd <= routeStart) throw new Error('pre-concurrency fixture expected OutboundRouter.route()');
    const route = [
        '    route(session, raw) {',
        '        // Chat-only content-risk turn recovery v1.',
        "        if (raw?.type === 'turn/start') {",
        '            const sessionId = session.header.id;',
        '            const startRecord = this.manager.findBySessionId(sessionId);',
        '            if (startRecord) noteRecoveryTurnStart({ record: startRecord, sessionId, turnId: raw.data?.turn });',
        '            return;',
        '        }',
        '        const event = parseEvent(raw);',
        '        if (event === undefined) return;',
        '        const sessionId = session.header.id;',
        '        const record = this.manager.findBySessionId(sessionId);',
        '        if (record === undefined) return;',
        '        switch (event.type) {',
        "            case 'assistant/chunk':", '                this.onChunk(sessionId, record, event);', '                break;',
        "            case 'assistant/message':", '                this.onMessage(sessionId, record, event);', '                break;',
        "            case 'tool/call':", '                this.onToolCall(event);', '                break;',
        "            case 'tool/result':", '                this.onToolResult(record, event, raw);', '                break;',
        "            case 'turn/end':", '                this.onTurnEnd(session.header.id, record, event, raw.data?.turn);', '                break;',
        '        }',
        '    }', '',
    ].join('\n');
    source = source.slice(0, routeStart) + route + source.slice(routeEnd);
    source = replaceOnce(source, '    onMessage(sessionId, record, event, originRecord = record) {',
        '    onMessage(sessionId, record, event) {', 'outbound message signature');
    source = replaceOnce(source, [
        '        if (buffer !== undefined && buffer.text.trim()) {',
        '            trackMergeBatchSend(originRecord, buffer.flush());',
        '            this.buffers.delete(sessionId);',
        '            return;',
        '        }',
    ].join('\n'), [
        '        if (buffer !== undefined && buffer.text.trim()) {',
        '            this.trackText(sessionId, buffer.flush());',
        '            this.buffers.delete(sessionId);',
        '            return;',
        '        }',
    ].join('\n'), 'outbound message buffer tracking');
    source = replaceOnce(source, "        trackMergeBatchSend(originRecord, this.send(record, fullText, 'sendMarkdown'));",
        "        this.trackText(sessionId, this.send(record, fullText, 'sendMarkdown'));", 'outbound message tracking');
    source = replaceOnce(source, '    onToolResult(record, event, raw, originRecord = record) {',
        '    onToolResult(record, event, raw) {', 'outbound tool signature');
    source = replaceOnce(source, "            trackMergeBatchSend(originRecord, this.send(record, formatToolFailure(), 'sendToolResultError'));",
        "            void this.send(record, formatToolFailure(), 'sendToolResultError');", 'outbound tool failure tracking');
    source = replaceOnce(source, "        trackMergeBatchSend(originRecord, this.send(record, text, 'sendToolResult'));",
        "        void this.send(record, text, 'sendToolResult');", 'outbound tool tracking');
    source = replaceOnce(source, '    onTurnEnd(sessionId, record, event, turnId, originRecord = record) {',
        '    onTurnEnd(sessionId, record, event, turnId) {', 'outbound turn signature');
    source = replaceOnce(source, '                trackMergeBatchSend(originRecord, buffer.flush());',
        '                void buffer.flush();', 'outbound turn flush tracking');
    source = replaceOnce(source, '                trackMergeBatchSend(originRecord, buffer.cancel());',
        '                buffer.cancel();', 'outbound turn cancel tracking');
    source = replaceOnce(source, '                    record: originRecord,\n                    sessionId,\n                    turnId,',
        '                    record,\n                    sessionId,\n                    turnId,', 'recovery originating record');
    source = replaceOnce(source,
        "                    notify: (text, replyTarget) => trackMergeBatchSend(originRecord, this.send({ ...record, replyTarget: replyTarget ?? record.replyTarget }, text, 'sendContentRiskRecovery')),",
        "                    notify: (text, replyTarget) => this.send({ ...record, replyTarget: replyTarget ?? record.replyTarget }, text, 'sendContentRiskRecovery'),", 'recovery notice tracking');
    source = replaceOnce(source, "                trackMergeBatchSend(originRecord, this.send(record, formatProviderFailure(failure), 'sendTurnEndError'));",
        "                void this.send(record, formatProviderFailure(failure), 'sendTurnEndError');", 'provider failure tracking');
    return source;
});

await edit('transport/streaming-writer.js', (source) => {
    source = replaceOnce(source, '    // Chat-only awaitable stream cancellation v1.\n', '', 'streaming cancellation marker');
    source = replaceOnce(source, '        if (this.finished)\n            return this.chain;', '        if (this.finished)\n            return;', 'streaming repeated abort result');
    return replaceOnce(source, '        return this.chain;\n    }', '    }', 'streaming abort completion return');
});

await edit('transport/outbound-buffer.js', (source) => {
    source = replaceOnce(source, [
    '    /** 发送所有累积文本：流式优先，降级静态 */',
    '    flush() {',
    '        if (this.flushPromise)',
    '            return this.flushPromise;',
    '        if (!this.buffer.trim())',
    '            return Promise.resolve();',
    '        this.flushing = true;',
    '        const completion = Promise.resolve().then(async () => {',
    '            try {',
    '                if (this.writer) {',
    '                    await this.writer.finish();',
    '                    // 流式成功（未降级）→ 直接返回',
    '                    if (!this.writer.shouldFallback)',
    '                        return;',
    '                }',
    '                // 降级：静态发送（writer 不存在 or 流式失败）',
    '                const chunks = chunkMarkdownText(this.buffer, this.limit);',
    '                for (const chunk of chunks) {',
    '                    await this.bot.sendMarkdown(this.record.replyTarget, chunk);',
    '                }',
    '            }',
    '            catch (err) {',
    '                this.logger.error(`im-qqbot: flush failed: ${err instanceof Error ? err.message : String(err)}`);',
    '            }',
    '            finally {',
    "                this.buffer = '';",
    '                this.flushing = false;',
    '                this.flushPromise = undefined;',
    '            }',
    '        });',
    '        this.flushPromise = completion;',
    '        return completion;',
    '    }',
].join('\n'), [
    '    /** 发送所有累积文本：流式优先，降级静态 */',
    '    async flush() {',
    '        if (this.flushing || !this.buffer.trim())',
    '            return;',
    '        this.flushing = true;',
    '        try {',
    '            if (this.writer) {',
    '                await this.writer.finish();',
    '                // 流式成功（未降级）→ 直接返回',
    '                if (!this.writer.shouldFallback)',
    '                    return;',
    '            }',
    '            // 降级：静态发送（writer 不存在 or 流式失败）',
    '            const chunks = chunkMarkdownText(this.buffer, this.limit);',
    '            for (const chunk of chunks) {',
    '                await this.bot.sendMarkdown(this.record.replyTarget, chunk);',
    '            }',
    '        }',
    '        catch (err) {',
    '            this.logger.error(`im-qqbot: flush failed: ${err instanceof Error ? err.message : String(err)}`);',
    '        }',
    '        finally {',
    "            this.buffer = '';",
    '            this.flushing = false;',
    '        }',
    '    }',
].join('\n'), 'shared outbound buffer flush');
    return replaceOnce(source, [
    '    // Chat-only awaitable stream cancellation v1.',
    '    cancel() {',
    '        const completion = this.writer?.abort();',
    "        this.buffer = '';",
    '        return Promise.all([this.flushPromise, completion].filter(Boolean));',
    '    }',
].join('\n'), [
    '    cancel() {',
    '        this.writer?.abort();',
    "        this.buffer = '';",
    '    }',
].join('\n'), 'outbound buffer cancellation');
});

process.stdout.write('Prepared pre-concurrency adapter volume fixture.\n');
