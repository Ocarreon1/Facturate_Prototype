// Lo que ya se sabe de algunos portales. Son notas para Skyvern y la dirección correcta, no un guion por sitio.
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
const PORTALS = [LACOMER];

export function portalHint({ portalUrl = "", merchant = "" } = {}) {
  let host = ""; try { host = new URL(portalUrl).hostname.toLowerCase(); } catch { /* sin liga */ }
  return PORTALS.find(p => p.test.test(host)) || PORTALS.find(p => p.name.test(merchant)) || null;
}
