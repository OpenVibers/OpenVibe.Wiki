'use strict';

/** Both Wiki consumers of Network's public term registry use the same limits as
 * openvibe-shared/ov-terms-linker: at most 2 MiB of response bytes, and the
 * shared matcher's raw entry ceiling. Reject the whole answer, not a partial
 * registry, so the callers' existing stale/empty behavior remains distinct. */
const { LIMITS } = require('openvibe-shared/ov-terms');
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_TERMS = LIMITS.terms;

function registryTerms(body) {
    if (!body || typeof body !== 'object' || !Array.isArray(body.terms) || body.terms.length > MAX_TERMS) return null;
    if (body.count !== undefined && body.count !== body.terms.length) return null;
    return body.terms;
}

const tooLarge = () => new Error(`terms registry answered more than ${MAX_BYTES} bytes`);
const checkAbort = (signal) => {
    if (signal && signal.aborted) throw new Error('terms registry read aborted');
};

// Release a declined response without interpreting its body.
async function release(body) {
    if (!body) return;
    try {
        if (typeof body.cancel === 'function') await body.cancel();
        else if (typeof body.destroy === 'function') body.destroy();
    } catch { /* already closed */ }
}

async function readRegistry(res, signal) {
    if (!res || !res.ok) {
        await release(res && res.body);
        throw new Error(`terms registry answered ${res && res.status}`);
    }
    const body = res.body;
    const declared = res.headers && typeof res.headers.get === 'function' ? Number(res.headers.get('content-length')) : NaN;
    if (Number.isFinite(declared) && declared > MAX_BYTES) {
        await release(body);
        throw tooLarge();
    }

    const chunks = [];
    let bytes = 0;
    const take = (value) => {
        if (value == null) return;
        const view = ArrayBuffer.isView(value) ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
            : value instanceof ArrayBuffer ? new Uint8Array(value) : null;
        if (!view && typeof value !== 'string') throw new Error('terms registry returned an unreadable body');
        const n = view ? view.byteLength : Buffer.byteLength(value, 'utf8');
        if (n > MAX_BYTES - bytes) throw tooLarge();
        if (!n) return;
        bytes += n;
        chunks.push(Buffer.from(view || value));
    };

    // Native fetch supplies a Web stream. Count decoded bytes as they arrive;
    // Content-Length alone can be absent or describe compressed bytes.
    if (body && typeof body.getReader === 'function') {
        const reader = body.getReader();
        const stop = () => { try { reader.cancel().catch(() => {}); } catch { /* closed */ } };
        if (signal) signal.addEventListener('abort', stop, { once: true });
        try {
            for (;;) {
                checkAbort(signal);
                const { done, value } = await reader.read();
                checkAbort(signal);
                if (done) break;
                take(value);
            }
        } catch (err) {
            stop();
            throw err;
        } finally {
            if (signal) signal.removeEventListener('abort', stop);
            reader.releaseLock();
        }
    } else if (body && typeof body[Symbol.asyncIterator] === 'function') {
        // A Node-style fetch stream: the same bound, without a buffering fallback.
        const stop = () => { if (typeof body.destroy === 'function') body.destroy(); };
        if (signal) signal.addEventListener('abort', stop, { once: true });
        try {
            checkAbort(signal);
            for await (const chunk of body) { checkAbort(signal); take(chunk); }
            checkAbort(signal);
        } catch (err) {
            stop();
            throw err;
        } finally {
            if (signal) signal.removeEventListener('abort', stop);
        }
    } else {
        await release(body);
        throw new Error('terms registry returned no readable stream');
    }

    let data;
    try { data = JSON.parse(Buffer.concat(chunks, bytes).toString('utf8')); }
    catch { throw new Error('terms registry answered invalid JSON'); }
    if (data && Array.isArray(data.terms) && data.terms.length > MAX_TERMS) throw new Error(`terms registry answered more than ${MAX_TERMS} terms`);
    const terms = registryTerms(data);
    if (!terms) throw new Error('terms registry answered without a terms list');
    return { data, terms };
}

module.exports = { readRegistry, registryTerms };
