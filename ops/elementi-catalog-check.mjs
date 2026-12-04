import { readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const catalogFile = new URL('../wp-content/plugins/ge-webtoprint-calculator/data/marketing-catalog.json', import.meta.url);
const source = 'elementi-public-storefront';
const maxPageBytes = 4_000_000;
const supplierSlugs = { 'boligrafo-plastico-rock': 'boligrafo-rock-win' };

function decodeAttribute(value) {
    const entities = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' };
    return value.replace(/&(#x[\da-f]+|#\d+|amp|quot|apos|lt|gt);/gi, (entity, code) => {
        const key = code.toLowerCase();
        if (key[0] !== '#') return entities[key];
        const point = key.startsWith('#x') ? parseInt(key.slice(2), 16) : Number(key.slice(1));
        return point <= 0x10ffff ? String.fromCodePoint(point) : entity;
    });
}

function publicVariants(html) {
    const data = html.match(/<form\b[^>]*?\sdata-product_variations\s*=\s*(["'])(.*?)\1/is);
    if (!data) return [];
    const rows = JSON.parse(decodeAttribute(data[2]));
    if (rows === false) return [];
    if (!Array.isArray(rows)) throw new Error('unexpected-variation-data');
    return rows.filter(row => row && row.attributes && typeof row.attributes === 'object');
}

function attributesKey(attributes) {
    return JSON.stringify(Object.entries(attributes).sort(([a], [b]) => a.localeCompare(b)));
}

function matchVariant(attributes, variants) {
    const entries = Object.entries(attributes);
    if (!entries.length) return null;
    const matches = variants.filter(({ attributes: candidate }) =>
        Object.keys(candidate).length === entries.length && entries.every(([key, value]) =>
            Object.hasOwn(candidate, key) && (candidate[key] === value || candidate[key] === '')
        )
    );
    return matches.length === 1 ? matches[0] : null;
}

function positiveInteger(value) {
    if (!/^\d+$/.test(String(value))) return null;
    const count = Number(value);
    return Number.isSafeInteger(count) && count > 0 ? count : null;
}

function publishedUnits(row) {
    if (row?.is_in_stock === false && row.backorders_allowed === false) return 0;
    if (row?.is_in_stock !== true) return null;
    const sign = decodeAttribute(String(row.availability_html ?? ''))
        .replace(/<[^>]+>/g, ' ').replaceAll('&nbsp;', ' ');
    const count = sign.match(/(?:^|\s)(\d+|\d{1,3}(?:\.\d{3})+)\s+disponibles?\b/i);
    return count ? positiveInteger(count[1].replaceAll('.', '')) : null;
}

export function inspectProduct(product, html) {
    const variants = publicVariants(html);
    return product.options.map(({ attributes = {} }) => {
        const row = matchVariant(attributes, variants);
        let availability = 'unknown';
        if (row?.is_in_stock === false) {
            availability = 'out_of_stock';
        } else if (row?.is_in_stock === true && row.is_purchasable === true && row.variation_is_active !== false) {
            availability = row.backorders_allowed === true ? 'orderable_backorders_allowed' : 'orderable';
        }
        const amount = row?.display_price;
        return {
            attributes,
            supplierSku: typeof row?.sku === 'string' && row.sku ? row.sku : null,
            availability,
            publicUnitPrice: Number.isFinite(amount) && amount > 0 ? amount : null,
            publicUnits: publishedUnits(row),
            publicMinimum: positiveInteger(row?.min_qty),
            publicStep: positiveInteger(row?.step),
        };
    });
}

export function compare(previous, current) {
    if (previous.source !== source || current.source !== source || !Array.isArray(previous.products)) {
        throw new Error('invalid-previous-report');
    }
    const priorProducts = new Map(previous.products.map(product => [product.key, product]));
    const changes = [];
    for (const product of current.products) {
        const prior = priorProducts.get(product.key);
        if (!prior) continue;
        if (product.observation !== prior.observation) {
            changes.push({ key: product.key, observation: [prior.observation, product.observation] });
        }
        const older = new Map(prior.variants.map(variant => [attributesKey(variant.attributes), variant]));
        for (const variant of product.variants) {
            const last = older.get(attributesKey(variant.attributes));
            if (!last) continue;
            const entry = { key: product.key, attributes: variant.attributes };
            if (last.availability !== variant.availability) {
                entry.availability = [last.availability, variant.availability];
            }
            for (const field of ['publicUnitPrice', 'publicUnits', 'publicMinimum', 'publicStep']) {
                if (Number.isFinite(last[field]) && Number.isFinite(variant[field]) && last[field] !== variant[field]) {
                    entry[field] = [last[field], variant[field]];
                }
            }
            if (Object.keys(entry).length > 2) changes.push(entry);
        }
    }
    return changes;
}

async function readPage(url) {
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new Error(`http-${response.status}`);
    if (!response.headers.get('content-type')?.includes('text/html')) throw new Error('unexpected-content-type');

    const decoder = new TextDecoder();
    let bytes = 0;
    let html = '';
    for await (const chunk of response.body) {
        bytes += chunk.byteLength;
        if (bytes > maxPageBytes) throw new Error('page-too-large');
        html += decoder.decode(chunk, { stream: true });
    }
    return html + decoder.decode();
}

export async function scanCatalog(catalog, { read = readPage, pause = () => delay(1_000) } = {}) {
    const products = [];
    for (const product of catalog) {
        const { key, name } = product;
        if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(key) || !Array.isArray(product.options)) {
            throw new Error('invalid-catalog');
        }
        const url = `https://www.elementi.com.ar/producto/${supplierSlugs[key] ?? key}/`;
        const result = { key, name, url, observation: 'ok', variants: [] };
        try {
            const html = await read(url);
            result.publicPricesAreNetArs = /precios no incluyen\s+i\.?v\.?a\.?[^<]{0,90}pesos argentinos/i.test(html);
            result.variants = inspectProduct(product, html);
            if (result.variants.every(row => row.availability === 'unknown' && row.publicUnitPrice === null)) {
                result.observation = 'unresolved';
            }
        } catch (error) {
            result.observation = 'failed';
            result.error = error.message;
        }
        products.push(result);
        if (result.error === 'http-403' || result.error === 'http-429') break;
        if (products.length < catalog.length) await pause();
    }
    return { source, checkedAt: new Date().toISOString(), products };
}

const snapshotFields = ['publicUnitPrice', 'publicUnits', 'publicMinimum', 'publicStep'];

export function mergeSnapshot(previous, report) {
    if (previous.source !== source || previous.version !== 1 || !Array.isArray(previous.products)) {
        throw new Error('invalid-store-snapshot');
    }
    const products = new Map(previous.products.map(product => [product.key, product]));
    let verified = 0;
    for (const product of report.products) {
        const previousProduct = products.get(product.key);
        const variants = new Map((previousProduct?.variants ?? []).map(row => [attributesKey(row.attributes), row]));
        for (const row of product.variants) {
            const facts = Object.fromEntries(snapshotFields.filter(field => Number.isFinite(row[field])).map(field => [field, row[field]]));
            if (!product.publicPricesAreNetArs) delete facts.publicUnitPrice;
            if (Object.keys(facts).length === 0) continue;
            const key = attributesKey(row.attributes);
            const saved = variants.get(key) ?? { attributes: row.attributes };
            variants.set(key, { ...saved, ...facts });
            verified += 1;
        }
        if (variants.size) products.set(product.key, { key: product.key, variants: [...variants.values()] });
    }
    return verified ? { source, version: 1, checkedAt: report.checkedAt, products: [...products.values()] } : null;
}

async function publishSnapshot(path, report) {
    let previous = { source, version: 1, products: [] };
    try {
        previous = JSON.parse(await readFile(path, 'utf8'));
    } catch (error) {
        if (error.code !== 'ENOENT') throw error;
    }
    const snapshot = mergeSnapshot(previous, report);
    if (!snapshot) return;
    const temporary = `${path}.${randomUUID()}.tmp`;
    try {
        await writeFile(temporary, JSON.stringify(snapshot) + '\n', { mode: 0o640, flag: 'wx' });
        await rename(temporary, path);
    } finally {
        await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
    }
}

async function main(args) {
    const { values } = (await import('node:util')).parseArgs({ args, options: {
        previous: { type: 'string' }, product: { type: 'string', multiple: true }, snapshot: { type: 'string' },
    } });
    const catalog = JSON.parse(await readFile(catalogFile, 'utf8'));
    const selected = values.product ? catalog.filter(product => values.product.includes(product.key)) : catalog;
    if (!selected.length || (values.product && selected.length !== new Set(values.product).size)) {
        throw new Error('unknown-product');
    }
    const previous = values.previous && JSON.parse(await readFile(values.previous, 'utf8'));
    const report = await scanCatalog(selected);
    if (previous) report.changes = compare(previous, report);
    if (values.snapshot) await publishSnapshot(values.snapshot, report);
    console.log(JSON.stringify(report, null, 2));
    if (report.products.every(product => product.observation !== 'ok')) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
}
