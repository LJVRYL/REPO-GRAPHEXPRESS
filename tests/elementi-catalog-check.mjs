import assert from 'node:assert/strict';
import test from 'node:test';
import { compare, inspectProduct, mergeSnapshot, scanCatalog } from '../ops/elementi-catalog-check.mjs';

const black = { attribute_pa_color: 'negro', attribute_pa_personalizacion: 'sin-personalizacion' };
const white = { ...black, attribute_pa_color: 'blanco' };
const product = { key: 'vaso-de-prueba', name: 'Vaso de prueba', options: [{ attributes: black }, { attributes: white }] };
const row = { attributes: black, sku: 'VASO-PRUEBA-N', is_purchasable: true, is_in_stock: true, display_price: 1200, max_qty: 999 };

function page(variations) {
    const encoded = JSON.stringify(variations).replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
    return `<form class="variations_form cart" data-product_variations="${encoded}"></form><p>Los precios no incluyen I.V.A y están expresados en Pesos Argentinos</p>`;
}

test('takes explicit stock flags and public prices only for the corresponding option', () => {
    const result = inspectProduct(product, page([row, { ...row, attributes: white, is_in_stock: false, display_price: 1400 }]));
    assert.deepEqual(result.map(({ availability }) => availability), ['orderable', 'out_of_stock']);
    assert.deepEqual(result.map(({ publicUnitPrice }) => publicUnitPrice), [1200, 1400]);
    assert.equal(result[0].publicUnits, null);
});

test('mirrors an explicitly published count and records minimum and increment', () => {
    const [available, soldOut] = inspectProduct(product, page([
        { ...row, availability_html: '<p class="stock">2.398 disponibles</p>', min_qty: 50, step: '50' },
        { ...row, attributes: white, is_in_stock: false, backorders_allowed: false },
    ]));
    assert.equal(available.publicUnits, 2398);
    assert.equal(available.publicMinimum, 50);
    assert.equal(available.publicStep, 50);
    assert.equal(soldOut.publicUnits, 0);
});

test('keeps missing and ambiguous matches unresolved', () => {
    const unresolved = inspectProduct(product, page(false));
    assert.deepEqual(unresolved.map(({ availability }) => availability), ['unknown', 'unknown']);
    const unspecifiedColor = { ...row, attributes: { ...black, attribute_pa_color: '' }, backorders_allowed: true };
    const ambiguous = inspectProduct(product, page([row, unspecifiedColor]));
    assert.equal(ambiguous[0].availability, 'unknown');
    assert.equal(ambiguous[1].availability, 'orderable_backorders_allowed');
});

test('refuses to replace verified quantities with ambiguous data', async () => {
    const empty = { source: 'elementi-public-storefront', version: 1, products: [] };
    const first = await scanCatalog([product], { read: async () => page([{ ...row, availability_html: '<p>503 disponibles</p>' }]) });
    const second = await scanCatalog([product], { read: async () => page([{ ...row, display_price: 1250 }]) });
    const snapshot = mergeSnapshot(mergeSnapshot(empty, first), second);
    const [variant] = snapshot.products[0].variants;
    assert.equal(variant.publicUnits, 503);
    assert.equal(variant.publicUnitPrice, 1250);
    assert.equal(mergeSnapshot(snapshot, { products: [] }), null);
});

test('leaves the previous price when Elementi does not declare net ARS', async () => {
    const previous = { source: 'elementi-public-storefront', version: 1, products: [{ key: product.key, variants: [{ attributes: black, publicUnitPrice: 1200 }] }] };
    const html = page([{ ...row, display_price: 1250, availability_html: '<p>500 disponibles</p>' }]).replace('Pesos Argentinos', 'USD');
    const report = await scanCatalog([product], { read: async () => html });
    const [variant] = mergeSnapshot(previous, report).products[0].variants;
    assert.equal(variant.publicUnitPrice, 1200);
    assert.equal(variant.publicUnits, 500);
});

test('stops fetching if the supplier blocks or rate limits the request', async () => {
    const report = await scanCatalog([product, { ...product, key: 'second-product' }], {
        read: async () => { throw new Error('http-403'); }, pause: async () => { throw new Error('unexpected retry'); },
    });
    assert.equal(report.products.length, 1);
    assert.equal(report.products[0].error, 'http-403');
});

test('reports observed changes and keeps fetch failures distinct from stock', async () => {
    const pause = async () => {};
    const previous = await scanCatalog([product], { read: async () => page([row]), pause });
    const current = await scanCatalog([product], {
        read: async () => page([{ ...row, is_in_stock: false, display_price: 1250 }]), pause,
    });
    assert.deepEqual(compare(previous, current), [{
        key: product.key, attributes: black, availability: ['orderable', 'out_of_stock'], publicUnitPrice: [1200, 1250],
    }]);

    const failed = await scanCatalog([product], { read: async () => { throw new Error('http-503'); }, pause });
    assert.deepEqual(compare(current, failed), [{ key: product.key, observation: ['ok', 'failed'] }]);
    assert.deepEqual(failed.products[0].variants, []);
    assert.deepEqual(compare(failed, failed), []);
});
