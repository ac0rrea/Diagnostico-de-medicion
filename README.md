# WE ARE · Diagnóstico de medición digital

Prototipo del Nivel 3 para una primera conversación entre Paid Media y Proyectos.

## Mostrar el prototipo

1. Abrir public/index.html en el navegador.
2. Elegir **Cargar ejemplo**. La auditoría, la URL y las evidencias son ficticias.
3. Completar URL, marca y nombre de quien revisa. La plataforma es opcional. La fecha se registra al guardar o generar el informe.
4. Abrir **Cómo hacer un diagnóstico** y revisar los controles. Cada uno tiene un estado y un espacio opcional para una nota o evidencia, con un ejemplo. El informe completo se puede descargar desde la ficha.

La ficha también se puede completar manualmente con una URL propia. La descarga genera un informe HTML independiente, legible en el navegador e imprimible. La derivación se registra en la ficha y en el informe, con campos para responsable, fecha y enlace a Monday.

## Extensión de eventos GA4

La carpeta `extension/` tiene una extensión de Chrome que detecta qué eventos de GA4 y GTM mide una tienda y alerta si faltan los importantes. Ver [extension/README.md](extension/README.md).

## GitHub y Netlify

Subir el contenido de esta carpeta al repositorio de GitHub conectado a Netlify. El archivo `netlify.toml` establece `public` como carpeta publicada y `netlify/functions` como carpeta de funciones. Netlify instala `@netlify/blobs` desde `package.json`. No se necesita un comando de compilación. Para probar el conjunto en desarrollo se puede usar `netlify dev`. Una publicación solo estática habilita el ejemplo y la ficha manual.

### Activar el historial compartido

1. En las variables de entorno del proyecto de Netlify, crear `HISTORY_ACCESS_CODE` con un código aleatorio de al menos 16 caracteres ASCII, sin espacios. Si se configuran ámbitos, incluir **Functions**. Compartir el código por el canal interno del equipo.
2. Volver a desplegar el proyecto. En el aplicativo, usar **Guardar en historial** o **Consultar historial** e ingresar el código. Se mantiene en memoria mientras la página está abierta.
3. Guardar una auditoría de prueba real y abrir **Historial** desde otro navegador con el mismo código. Debe aparecer el resumen.

Se guardan los últimos 100 resúmenes en un almacén de [Netlify Blobs](https://docs.netlify.com/build/data-and-storage/netlify-blobs/) asociado al sitio. El historial persiste al cerrar el navegador y al volver a desplegar el mismo proyecto de Netlify. Incluye marca, origen del sitio, responsable, plataforma, fecha y estados de checklist. Guardar de nuevo desde la misma ficha abierta actualiza su entrada. Las notas, evidencias y enlaces de seguimiento se incluyen en el informe descargable. Los escaneos exploratorios y el ejemplo ficticio quedan fuera del historial. Los registros locales de la versión anterior no se migran automáticamente. El código compartido da acceso al historial completo del equipo.

## Alcance del escaneo

La función revisa el HTML público de la URL y hasta dos rutas del mismo origen. Prioriza categoría y producto como en el Estimador WE ARE. Si encuentra una categoría pero no encuentra un producto en el primer HTML, intenta descubrirlo desde la categoría. Solicita HTTP(S) en puertos estándar, resuelve y fija IP públicas IPv4, vuelve a validar redirecciones y limita tiempo y tamaño. Omite acciones, checkout, autenticación y consultas en el recorrido del sitio.

El escaneo sugiere la marca cuando aparece declarada en el HTML, y la plataforma cuando reconoce una sola firma. Completa campos vacíos y solicita confirmarlos. En el checklist, propone notas a partir de señales visibles de GA4, GTM, Clarity y Meta Pixel. Se pueden agregar a una nota sin perder el texto manual. El estado siempre lo elige quien audita.

El escaneo también inspecciona el JavaScript de hasta dos contenedores GTM publicados detectados, mediante el endpoint público de Google, y busca etiquetas de Clarity, GA4 y Meta Pixel configuradas ahí. La señal se muestra con su origen. El contenedor puede incluir una etiqueta condicionada por consentimiento, rutas u otras reglas. La inspección no ejecuta JavaScript ni comprueba que la etiqueta se haya activado. Si falta una señal, el aplicativo dirige a la guía de verificación del checklist. Para confirmar ejecución se puede buscar una solicitud de recopilación de Clarity al navegar o revisar el disparo en GTM. Para confirmar recepción, se busca la sesión en Grabaciones del proyecto correspondiente.

Los estados del checklist los completa quien audita. Consentimiento, compras, CAPI y deduplicación requieren controles adicionales.

El prototipo utiliza un código de equipo para el historial. La derivación se comparte mediante el informe y el vínculo de seguimiento que se complete en la ficha.

## Pruebas

`npm test` ejecuta las pruebas del escaneo con el runner de Node, sin dependencias adicionales.
