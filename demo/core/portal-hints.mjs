// Lo que ya se sabe de algunos portales. Son notas para Browser Use y la dirección correcta, no un guion por sitio.
const LACOMER = {
  test: /(^|\.)(lacomer|sumesa|citymarket|fresko)\.com\.mx$/, name: /\b(la comer|sumesa|city ?market|fresko|comercial city fresko)\b/i,
  url: "https://www.lacomer.com.mx/emision-cfdiwebangular/#/lacomer",
  digits: 22, digitsHelp: "En La Comer hacen falta los 22 dígitos que están debajo del código de barras del ticket.",
  // Con este aviso el portal rechaza el ticket al consultarlo, ANTES de facturar: es seguro que no hubo factura.
  refusal: /aviso al consultar ticket/i,
  notes: `Portal de La Comer, Sumesa, City Market y Fresko:
- Si aparece el aviso inicial, ciérralo con «Enterado».
- Primera pantalla: RFC del cliente, código de la imagen y «Buscar». «Buscar» no factura.
- Después el portal muestra los datos guardados del cliente en solo lectura; la factura sale con ESOS datos. Compáralos y repórtalos en "campos" (también el correo). No pulses «Editar» ni «Guardar». Si coinciden, pulsa «Siguiente».
- Si el portal dice que el RFC no está registrado, detente y repórtalo como necesita_persona.
- En «Facturar Ticket» escribe el número de 22 dígitos y elige el uso de CFDI por su descripción. Deja marcadas «Enviar Correo» y «Facturar todos los artículos».
- OJO: el botón «Enviar» de esa pantalla consulta y FACTURA en el mismo clic. Es el botón final: no lo pulses y repórtalo en "boton_final".`,
};
// Visto en el portal y en su código público (31 dic 2026). El ticket solo imprime la página de la encuesta.
const WALMART = {
  test: /(^|\.)(walmartmexico\.com\.mx|walmart\.com(\.mx)?|miopinionwmx\.com|bodegaaurrera\.com\.mx)$/, name: /\b(wal-?mart|bodega aurrera)\b/i,
  url: "https://facturacion.walmartmexico.com.mx/", explore: true,
  id: /^TC\b/i, extra: /^TR\b/i, printed: /\bTC\s*#?\s*:?\s*(\d[\d ]{14,28}\d)/i,
  // Respuesta del SAT al intentar emitir: es seguro que no hubo factura.
  refusal: /no se identific[oó] la forma de pago/i,
  notes: `Portal de Walmart, Walmart Express y Bodega Aurrera:
- Inicio: cierra el aviso con «Aceptar» y pulsa «Obtener factura». Pide RFC del cliente, código postal, número de ticket (TC#) y transacción (TR#, 5 dígitos con sus ceros). Los botones tardan en responder.
- Pantalla de datos (/address): cierra el aviso «Importante» con su «Aceptar». Llena razón social, correo y régimen; el uso de factura carga después del régimen. El «Aceptar» de este formulario NO factura: púlsalo para avanzar.
- Si pide la forma de pago y no la tienes, detente y repórtalo como falta_dato.
- Última pantalla (/invoiceSelection): deja «Enviar a correo electrónico» y revisa el correo. Ahí «Facturar» SÍ emite: es el botón final, no lo pulses.
- Si el botón dice «Refacturar», el ticket ya tiene factura: repórtalo como ya_facturado.`,
};
const PORTALS = [LACOMER, WALMART];

export function portalHint({ portalUrl = "", merchant = "" } = {}) {
  let host = ""; try { host = new URL(portalUrl).hostname.toLowerCase(); } catch { /* sin liga */ }
  return PORTALS.find(p => p.test.test(host)) || PORTALS.find(p => p.name.test(merchant)) || null;
}
