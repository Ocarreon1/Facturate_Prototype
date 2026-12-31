// Lo comprobado a mano en intentos reales. Es el punto de partida de la memoria: nunca lleva datos de clientes ni de tickets.
// `aliases`: direcciones que imprime el ticket. `entryUrl`: dónde se factura de verdad, solo si es otra.
export const SEEDS = [
  { id: "grupotelnet.com.mx/facturar", name: "Grupo Telnet (Smart Restaurant)", connection: "NONE", captcha: true,
    aliases: ["grupotelnet.com.mx/facturar", "externo.grupotelnet.com.mx:9308/facturar", "pdv.grupotelnet.com.mx:9308/facturar"],
    notes: "La liga impresa redirige a un servidor con puerto :9308, que solo abre sin proxy. Tres pasos: 1) RFC, correo, clave del ticket (solo letras, máximo 19) y monto total antes de descuentos, con CAPTCHA de Google y «Siguiente»; 2) nombre, código postal, régimen y uso de CFDI; 3) revisar totales y «Facturar», que es el botón final. El ticket se factura solo dentro del mes de consumo." },
  { id: "webportal.edicomgroup.com/customers/loccitanemx/search.htm", name: "L'Occitane", entryUrl: "https://webportal.edicomgroup.com/customers/loccitanemx/search.htm",
    aliases: ["mx.loccitane.com", "webportal.edicomgroup.com/customers/loccitanemx/search.htm", "webportal.edicomgroup.com/customers/loccitanemx"],
    notes: "El ticket solo imprime el sitio general; el portal de compras en boutique es este de Edicom. La fecha va como dd/mm/aaaa con el año completo. Al terminar, «Descargar fuente» entrega el XML." },
  { id: "facturacion.cyamoda.com", name: "C&A", entryUrl: "https://facturacion.cyamoda.com/", aliases: ["cyamoda.com", "facturacion.cyamoda.com"], notes: "El ticket imprime el sitio de la tienda; se factura en facturacion.cyamoda.com." },
];
