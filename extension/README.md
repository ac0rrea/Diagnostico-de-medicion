# WE ARE · Diagnóstico de eventos GA4 (extensión de Chrome)

Detecta qué eventos de GA4 y Google Tag Manager mide una tienda online, los compara con un parámetro base de e-commerce y alerta si faltan los importantes. Usa los mismos estados que el aplicativo de diagnóstico.

## Instalar (una sola vez)

1. Descargar el zip `weare-eventos-ga4-vX.Y.Z.zip` y descomprimirlo en una carpeta que no se vaya a borrar.
2. Abrir `chrome://extensions` y activar **Modo de desarrollador** (arriba a la derecha).
3. Tocar **Cargar descomprimida** y elegir la carpeta descomprimida.
4. Fijar la extensión con el ícono de la pieza de rompecabezas para tenerla a mano.

Para actualizar, reemplazar el contenido de la carpeta por el del zip nuevo y tocar el botón de recargar de la extensión en `chrome://extensions`.

## Usar

1. Abrir la tienda en una pestaña y tocar el ícono de la extensión. Se abre el panel lateral.
2. Tocar **Recorrido automático**. La extensión detecta el tipo de sitio (se puede cambiar en el panel):
   - **E-commerce:** abre la home, toca un banner, prueba el buscador, entra a una categoría con productos (descarta las páginas de contenido), abre un producto, elige talle o variante, lo agrega al carrito, abre el carrito (el de verdad, no el aviso de "producto agregado"), toca "Iniciar compra", completa el checkout con datos de prueba (e-mail @example.com, código postal 1425, primer envío, transferencia o efectivo como pago) y al final quita el producto del carrito con el tacho o el botón "-". **Nunca completa datos de tarjeta y frena antes del botón que genera el pedido**, salvo que se active "Hacer también la compra de prueba".
   - **Leads y contratación:** elige una localidad si el sitio la pide, busca los planes, toca WhatsApp o teléfono (sin abrir la conversación), toca "Contratar" o "Lo quiero" y abre el formulario. Si se marca la opción, escribe y borra en un campo para probar form_start. **Nunca envía el formulario.**

   Un paso cuenta como hecho solo si hay prueba de que pasó (por ejemplo, el carrito cambió). Si no, queda para hacerlo a mano y sus eventos salen como "No verificable", no como faltantes.
3. Si un paso no se puede hacer solo (por ejemplo, un botón poco común), el panel lo marca y se hace a mano. Los eventos se registran igual. Con **Hecho** se marca un paso recorrido a mano.
4. **Prueba autorizada:** con autorización del cliente, tocar **Registrar compra de prueba** (o **Registrar envío de prueba** en un sitio de leads), completar la compra o el formulario en la pestaña y tocar **Terminé la prueba**. Así se verifican purchase, envío, pago y la conversión del formulario.
5. **Descargar informe** genera un HTML para compartir con el equipo y con la marca. La primera parte explica en lenguaje simple qué se encontró: un veredicto, el recorrido por etapas con su estado, los hallazgos con por qué importan y los próximos pasos. El detalle técnico por evento queda como anexo al final.
6. Con **Copiar resumen** se pega el resultado en la ficha del aplicativo o en Monday.

También se puede elegir **Recorrer a mano** para hacer todo el recorrido sin automatización.

El carrito de la tienda queda con el producto agregado. Conviene usar una ventana de Chrome sin sesiones de cliente abiertas.

## Qué revisa

### E-commerce

| Nivel | Eventos | Si faltan |
| --- | --- | --- |
| Críticos | view_item, add_to_cart, begin_checkout, purchase | Alerta roja |
| Recomendados | view_item_list, select_item, view_cart, remove_from_cart, add_shipping_info, add_payment_info | Alerta naranja |
| Buenas prácticas | search (o view_search_results) | Sugerencia |
| Sugerencias opcionales | sign_up, login, add_to_wishlist, view_promotion, select_promotion | Sin peso en el diagnóstico ni en los hallazgos |

En Tiendanube, la integración nativa de GA4 mide sola view_item_list, select_item, view_item, add_to_cart, remove_from_cart, view_cart, begin_checkout, add_shipping_info, add_payment_info y purchase, así que todos se pueden exigir. Favoritos, promociones, login y registro dependen del tema o de configuración manual.

### Leads y contratación

| Nivel | Eventos | Si faltan |
| --- | --- | --- |
| Crítico | Conversión del formulario: generate_lead o un evento propio (por ejemplo, form_submit_venta) | Alerta roja |
| Recomendados | view_item_list (planes), clic en contratar (select_item o propio), form_start | Alerta naranja |
| Buenas prácticas | Clic a WhatsApp o teléfono, form_submit | Sugerencia |

Si la conversión se dispara sin que se haya enviado el formulario (por ejemplo, al abrir la página), la marca **Con errores**, porque infla las conversiones. También avisa si el sitio sigue cargando Universal Analytics y si el recorrido pasa por varios dominios con propiedades distintas.

### Validaciones

En los eventos de e-commerce valida `currency`, `value` e `items`, y en purchase también `transaction_id`. Avisa si `value` no es numérico, si `currency` no es un código de 3 letras o si un evento llega duplicado o a varias propiedades.

Combina tres fuentes:

- **GA4:** cada envío a `/g/collect`, incluido GA4 server-side que conserve esa ruta o los parámetros `v=2` y `tid=G-…`.
- **dataLayer:** lo que el sitio empuja, aunque no llegue a GA4.
- **GTM:** los eventos GA4 configurados en el contenedor publicado. Solo se leen; el contenedor no se ejecuta.

## Estados

- **Correcto:** llegó a GA4 con los parámetros clave.
- **Parcial:** llegó a GA4 sin algún parámetro clave, o está en el dataLayer pero no llegó a GA4 (revisar etiqueta o consentimiento).
- **Con errores:** llegó a GA4 con parámetros mal formados.
- **No detectado:** el recorrido pasó por ese paso y el evento no apareció.
- **No verificable:** el recorrido no llegó a ese paso. Purchase queda así salvo una compra de prueba autorizada.
- **Pendiente:** todavía no empezó el diagnóstico.

## Privacidad

La extensión solo registra mientras hay un diagnóstico abierto y solo en la pestaña donde se empezó. Los datos quedan en la memoria del navegador y se borran al cerrar la pestaña o tocar **Empezar de nuevo**. No envía nada a servidores de WE ARE ni de terceros; lo único que descarga es el contenedor GTM público de la tienda.

## Desarrollo

- `npm test`: pruebas de los lectores de GA4, GTM y la evaluación.
- `node test/e2e.mjs`: carga la extensión en Chromium con Playwright y corre el recorrido contra una tienda demo local (`test/demo-store/server.mjs`). Con `--url https://sitio.com/` corre contra un sitio real y con `--type` habilita escribir en formularios.
- `./build-zip.sh`: arma el zip para repartir en `dist/`.
- `node test/e2e.mjs --report informe.html`: guarda el informe generado.

## Datos de GA4 y Tag Manager (opcional, v0.4.0)

Si quien revisa tiene acceso a la propiedad de GA4 o al contenedor de GTM del sitio, puede tocar **Conectar con Google** en el panel (solo lectura). La extensión:

- Busca la propiedad de GA4 que recibe los datos del sitio y trae los últimos 28 días por evento, los eventos clave, el tiempo real y la calidad de `purchase` (sin `transaction_id` o sin ingresos). Lo que el recorrido no pudo probar pasa a *Correcto* o *No detectado* según esos datos.
- Lee la versión publicada de cada contenedor GTM detectado: etiquetas pausadas o sin disparador, cambios sin publicar y conversiones que se activan al cargar una página.
- Tag Assistant no tiene API pública: el panel tiene un botón para abrirlo.

Configuración (una vez): proyecto de Google Cloud con Google Analytics Admin API, Google Analytics Data API y Tag Manager API habilitadas; ID de cliente OAuth tipo *Aplicación web* con la URI de redireccionamiento `https://<id-de-la-extensión>.chromiumapp.org/` (el panel la muestra en *Configurar conexión*). El ID de cliente se carga en el panel o al armar el zip con `GOOGLE_CLIENT_ID=... ./build-zip.sh`. El campo `key` del manifest fija el ID de la extensión para que esa URI no cambie. El permiso de Google queda solo en la memoria de la sesión del navegador.

Pruebas: `node test/e2e.mjs --google` simula las API de Google.

## Informe como link (v0.7.0)

**Publicar link** sube el informe al aplicativo (diagnostico-de-medicion.netlify.app) y copia un link fijo por sitio: cada vez que se publica el mismo sitio, el link muestra la versión nueva (se guardan las últimas 10; `?v=N` abre una anterior). La primera vez pide el código del equipo, el mismo del historial del aplicativo, y lo guarda solo en ese Chrome.

- El link es largo y aleatorio, no aparece en buscadores y no necesita código para verse: compartirlo solo con el equipo y la marca.
- Requiere la variable `HISTORY_ACCESS_CODE` (16 caracteres o más) configurada en Netlify.
- `GET /api/informes` con el código lista los informes publicados y `DELETE /api/informes?token=...` despublica uno.

## Checkout de prueba (v0.6.0, perfil E-commerce)

- **Completar el checkout con datos de prueba** (prendida por defecto): contacto, dirección, primer envío y un medio de pago sin tarjeta. Marca "Envío en el checkout" y "Pago en el checkout" como hechos solo si se pudo avanzar o llegó el evento.
- **Hacer también la compra de prueba** (apagada, pide confirmación): toca "Finalizar compra" con transferencia o efectivo. Crea un pedido real que hay que cancelar en el panel de la tienda. Si el único pago es con tarjeta o sigue en una pasarela externa, frena ahí.

## Mapa de formularios (v0.5.0, perfil Leads)

Al final del recorrido automático, la extensión busca todos los formularios del sitio (home y páginas del menú), agrupa los que comparten plantilla (por ejemplo, un formulario por plan) y de cada uno detecta los pasos, los campos y cómo se envía.

- **Avanzar con datos de prueba** (activado por defecto): completa cada paso con datos reconocibles ("Prueba Diagnóstico", `diagnostico.weare@example.com`, números de prueba), sube una imagen que dice "PRUEBA" donde pide fotos y dibuja un trazo donde pide firma. Registra qué eventos llegan a GA4 al llegar a cada paso. Frena si un paso pide un código de verificación.
- **Enviar también el formulario** (desactivado por defecto): hace el envío final. Crea una solicitud real en el sistema del cliente: avisarle antes.
- El informe suma el mapa de formularios (qué paso se mide y cuál no) y, en el anexo, la especificación para medir cada paso con `form_step` y la conversión con `generate_lead`.
