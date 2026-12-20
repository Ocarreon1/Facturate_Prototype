// Pruebas del LECTOR (esquema estructurado, separación de voucher bancario, códigos de barras,
// tokens no estándar y sucursal/storeCode sin regex). Solo datos sintéticos; sin red.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { READER_SCHEMA, READER_SYSTEM, BILLING_IDENTIFIER_KINDS, readTicketReal, normalizeTicketFields } from "../core/real-adapters.mjs";
import { Orchestrator } from "../core/orchestrator.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));

test("READER_SCHEMA incluye branchName, storeCode, purchaseTime, paymentReference y billingIdentifiers[] junto a los campos existentes", () => {
  const expected = [
    "readable", "merchant", "merchantRfc", "businessAddress",
    "branchName", "storeCode", "purchaseDate", "purchaseTime", "total",
    "ticketNumber", "folio", "referencia", "paymentReference", "billingIdentifiers",
    "portalUrl", "receiptText", "clientDataFound",
  ];
  for (const field of expected) {
    assert.ok(READER_SCHEMA.required.includes(field), `required debe incluir ${field}`);
    assert.ok(field in READER_SCHEMA.properties, `properties debe incluir ${field}`);
  }
  assert.equal(READER_SCHEMA.additionalProperties, false);
  const bi = READER_SCHEMA.properties.billingIdentifiers;
  assert.equal(bi.type, "array");
  assert.equal(bi.items.type, "object");
  assert.equal(bi.items.additionalProperties, false);
  assert.deepEqual(bi.items.required, ["label", "value", "kind"]);
  assert.deepEqual(bi.items.properties.kind.enum, BILLING_IDENTIFIER_KINDS);
});

test("READER_SYSTEM separa voucher bancario de ticketNumber, cubre códigos de barras y tokens TC#/TR, y es genérico", () => {
  assert.match(READER_SYSTEM, /paymentReference/);
  assert.match(READER_SYSTEM, /billingIdentifiers/);
  assert.match(READER_SYSTEM, /codigo de barras/i);
  assert.match(READER_SYSTEM, /TC #|TR/);
  assert.match(READER_SYSTEM, /storeCode/);
  assert.match(READER_SYSTEM, /branchName/);
  assert.match(READER_SYSTEM, /purchaseTime/);
  assert.doesNotMatch(READER_SYSTEM, /ponlo en ticketNumber \(y tambien en referencia\)/i);
  for (const brand of ["steren", "sumesa", "costco", "walmart", "lacomer", "mcdonald", "villa rica", "twin peaks"]) {
    assert.equal(READER_SYSTEM.toLowerCase().includes(brand), false, `prompt no debe mencionar ${brand}`);
  }
});

test("normalizeTicketFields: una Referencia de voucher bancario (paymentReference) NUNCA sobrescribe ticketNumber ni referencia", () => {
  const out = normalizeTicketFields({
    merchant: "Comercio Sintetico SA de CV",
    merchantRfc: "XAXX010101000",
    branchName: "Sucursal Norte",
    storeCode: "01030",
    purchaseDate: "10/12/2026",
    purchaseTime: "17:41:29",
    total: "100.00",
    ticketNumber: "261210174109",
    referencia: "261210174109",
    paymentReference: "261210174109",
    billingIdentifiers: [
      { label: "Identificador", value: "10030000012747", kind: "ticket_id" },
      { label: "Referencia", value: "261210174109", kind: "reference" },
    ],
  });
  assert.equal(out.paymentReference, "261210174109");
  assert.equal(out.ticketNumber, "10030000012747", "debe recuperar el identificador real del ticket");
  assert.equal(out.referencia, null, "referencia no debe duplicar paymentReference");
  assert.deepEqual(out.billingIdentifiers, [{ label: "Identificador", value: "10030000012747", kind: "ticket_id" }]);
});

test("normalizeTicketFields: si ticketNumber coincide con paymentReference y no hay otro ID, queda null", () => {
  const out = normalizeTicketFields({
    ticketNumber: "261210174109",
    paymentReference: "261210174109",
    billingIdentifiers: [],
  });
  assert.equal(out.ticketNumber, null);
  assert.equal(out.paymentReference, "261210174109");
});


test("normalizeTicketFields: conserva códigos de barras lineales largos (20-22 dígitos) y los promueve si falta ticketNumber", () => {
  const out22 = normalizeTicketFields({
    ticketNumber: null,
    billingIdentifiers: [
      { label: "Codigo de barras", value: "7488 5909 4667 4074 0874 79", kind: "barcode" },
    ],
  });
  assert.equal(out22.billingIdentifiers.length, 1);
  assert.equal(out22.billingIdentifiers[0].value, "7488590946674074087479");
  assert.equal(out22.ticketNumber, "7488590946674074087479");

  const out20 = normalizeTicketFields({
    ticketNumber: "0012 3456 7890 1234 5678",
    billingIdentifiers: [
      { label: "Barcode", value: "0012 3456 7890 1234 5678", kind: "barcode" },
    ],
  });
  assert.equal(out20.ticketNumber, "00123456789012345678", "conserva ceros a la izquierda en 20 dígitos");
  assert.equal(out20.billingIdentifiers[0].value, "00123456789012345678");
});

test("normalizeTicketFields: captura tokens no estándar (TC # / TR / Cuenta alfanumérica) sin mutilarlos", () => {
  const out = normalizeTicketFields({
    ticketNumber: "TC #: FBEC95A6",
    billingIdentifiers: [
      { label: "TC #", value: "TC #: FBEC95A6", kind: "tc_tr" },
      { label: "TR", value: "TR: 00412", kind: "tc_tr" },
      { label: "Cuenta", value: "6U9UJ92G8YV", kind: "account_code" },
    ],
  });
  assert.equal(out.ticketNumber, "FBEC95A6");
  assert.deepEqual(out.billingIdentifiers, [
    { label: "TC #", value: "FBEC95A6", kind: "tc_tr" },
    { label: "TR", value: "00412", kind: "tc_tr" },
    { label: "Cuenta", value: "6U9UJ92G8YV", kind: "account_code" },
  ]);
});

test("normalizeTicketFields: conserva códigos numéricos de tienda con ceros a la izquierda y acentos en branchName", () => {
  const a = normalizeTicketFields({ branchName: "San Ángel", storeCode: "01030", purchaseTime: "09:50" });
  assert.equal(a.branchName, "San Ángel");
  assert.equal(a.storeCode, "01030");
  assert.equal(a.purchaseTime, "09:50");

  const b = normalizeTicketFields({ branchName: "Coyoacán", storeCode: "Suc. 0163", purchaseTime: "10:14 PM" });
  assert.equal(b.branchName, "Coyoacán");
  assert.equal(b.storeCode, "0163");
  assert.equal(b.purchaseTime, "10:14 PM");

  const c = normalizeTicketFields({ branchName: null, storeCode: "Sucursal 713" });
  assert.equal(c.branchName, null);
  assert.equal(c.storeCode, "713");
});

test("normalizeTicketFields: descarta etiquetas CHK y operacionales (Mesa/Mesero/Reimpresion) y promueve el ID real", () => {
  const out = normalizeTicketFields({
    ticketNumber: "127785",
    referencia: "4727127785081034",
    billingIdentifiers: [
      { label: "CHK", value: "127785", kind: "ticket_id" },
      { label: "Mesa", value: "108/1", kind: "other" },
      { label: "Referencia", value: "4727127785081034", kind: "reference" },
    ],
  });
  assert.equal(out.ticketNumber, "4727127785081034");
  assert.deepEqual(out.billingIdentifiers, [
    { label: "Referencia", value: "4727127785081034", kind: "reference" },
  ]);
});

test("readTicketReal envía el esquema nuevo y devuelve campos normalizados (sin red)", async () => {
  const realFetch = globalThis.fetch;
  let capturedBody = null;
  globalThis.fetch = async (url, init) => {
    assert.match(String(url), /api\.anthropic\.com\/v1\/messages/);
    capturedBody = JSON.parse(init.body);
    return new Response(JSON.stringify({
      model: "claude-haiku-5-5",
      usage: { input_tokens: 100, output_tokens: 50 },
      content: [{
        type: "text",
        text: JSON.stringify({
          readable: true,
          merchant: "Comercio de Prueba",
          merchantRfc: "XAXX010101000",
          businessAddress: "Av. Reforma 100, Cuauhtémoc, CDMX",
          branchName: "Reforma Ángel",
          storeCode: "01030",
          purchaseDate: "19/12/2026",
          purchaseTime: "20:50",
          total: "150.00",
          ticketNumber: "999999999999",
          folio: "F-0042",
          referencia: "999999999999",
          paymentReference: "999999999999",
          billingIdentifiers: [
            { label: "TC #", value: "FBEC95A6", kind: "tc_tr" },
            { label: "Folio venta", value: "F-0042", kind: "folio" },
            { label: "Referencia tarjeta", value: "999999999999", kind: "reference" },
          ],
          portalUrl: "https://facturacion.example.invalid/",
          receiptText: "Comercio de Prueba Sucursal Reforma Ángel Tienda 01030 TC #: FBEC95A6 Total 150.00",
          clientDataFound: "",
        }),
      }],
    }), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const res = await readTicketReal({
      bytes: new Uint8Array([1, 2, 3]),
      mime: "image/jpeg",
      env: { ANTHROPIC_API_KEY: "test-key" },
    });
    assert.deepEqual(capturedBody.output_config.format.schema, READER_SCHEMA);
    assert.equal(res.fields.branchName, "Reforma Ángel");
    assert.equal(res.fields.storeCode, "01030");
    assert.equal(res.fields.purchaseTime, "20:50");
    assert.equal(res.fields.paymentReference, "999999999999");
    assert.equal(res.fields.ticketNumber, "FBEC95A6", "voucher no sobrescribe el TC# real");
    assert.equal(res.fields.referencia, null);
    assert.equal(res.fields.billingIdentifiers.length, 2);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("orchestrator: no usa regex sobre receiptText para sucursal; toma branchName/storeCode del esquema del lector", async () => {
  const orchSrc = readFileSync(join(__dirname, "..", "core", "orchestrator.mjs"), "utf8");
  assert.doesNotMatch(orchSrc, /\(\?:sucursal\|suc\\\.\?\|tienda\)/, "el regex frágil de sucursal fue eliminado");

  const realFetch = globalThis.fetch;
  const mockRead = (payload) => {
    globalThis.fetch = async () => new Response(JSON.stringify({
      model: "claude-haiku-5-5",
      content: [{ type: "text", text: JSON.stringify(payload) }],
    }), { status: 200, headers: { "content-type": "application/json" } });
  };

  try {
    mockRead({
      readable: true, merchant: "Comercio de Prueba", merchantRfc: "XAXX010101000",
      businessAddress: "Calle 1", branchName: null, storeCode: "01030",
      purchaseDate: "19/12/2026", purchaseTime: "10:00", total: "50.00",
      ticketNumber: "10007", folio: null, referencia: null, paymentReference: null,
      billingIdentifiers: [{ label: "Ticket", value: "10007", kind: "ticket_id" }],
      portalUrl: null, receiptText: "Sucursal 713 Texto Confuso", clientDataFound: "",
    });
    const o1 = new Orchestrator({ env: { ANTHROPIC_API_KEY: "test-key" } });
    const j1 = { id: "j1", state: "recibido", ticketInput: {}, keys: null };
    o1.jobs.set(j1.id, j1);
    await o1._runReal(j1, { bytes: new Uint8Array([1]), mime: "image/jpeg", profile: {} });
    assert.equal(j1.ticket.storeCode, "01030");
    assert.equal(j1.ticket.branchName, null);
    assert.equal(j1.ticket.branch, "01030");

    mockRead({
      readable: true, merchant: "Comercio de Prueba", merchantRfc: "XAXX010101000",
      businessAddress: "Calle 2", branchName: "Coyoacán Ángel", storeCode: "0163",
      purchaseDate: "19/12/2026", purchaseTime: "10:00", total: "50.00",
      ticketNumber: "10008", folio: null, referencia: null, paymentReference: null,
      billingIdentifiers: [], portalUrl: null, receiptText: "Sucursal Otra", clientDataFound: "",
    });
    const o2 = new Orchestrator({ env: { ANTHROPIC_API_KEY: "test-key" } });
    const j2 = { id: "j2", state: "recibido", ticketInput: {}, keys: null };
    o2.jobs.set(j2.id, j2);
    await o2._runReal(j2, { bytes: new Uint8Array([1]), mime: "image/jpeg", profile: {} });
    assert.equal(j2.ticket.branchName, "Coyoacán Ángel");
    assert.equal(j2.ticket.storeCode, "0163");
    assert.equal(j2.ticket.branch, "Coyoacán Ángel");

    mockRead({
      readable: true, merchant: "Comercio de Prueba", merchantRfc: "XAXX010101000",
      businessAddress: "Calle 3", branchName: null, storeCode: null,
      purchaseDate: "19/12/2026", purchaseTime: null, total: "50.00",
      ticketNumber: "10009", folio: null, referencia: null, paymentReference: null,
      billingIdentifiers: [], portalUrl: null, receiptText: "Sucursal Falsa En Texto", clientDataFound: "",
    });
    const o3 = new Orchestrator({ env: { ANTHROPIC_API_KEY: "test-key" } });
    const j3 = { id: "j3", state: "recibido", ticketInput: {}, keys: null };
    o3.jobs.set(j3.id, j3);
    await o3._runReal(j3, { bytes: new Uint8Array([1]), mime: "image/jpeg", profile: {} });
    assert.equal(j3.ticket.branch, "");
  } finally {
    globalThis.fetch = realFetch;
  }
});
