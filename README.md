# GALLETITA 💗 — versión 1.0

Varias soundboards (pestañas) con imagen propia por sonido + control de micrófono (volumen, ecualizador de graves/medios/agudos, supresor de ruido y monitoreo) para Windows.

## Por qué este stack

**Electron + Web Audio API.**

- Lista y usa los dispositivos reales de Windows: micrófonos con `getUserMedia` y salidas con `setSinkId`.
- El procesado de audio corre en tiempo real, en un hilo propio (AudioWorklet), con filtros nativos.
- El supresor de ruido usa **RNNoise** (la red neuronal de Xiph/Mozilla) compilado a WebAssembly, así que no hace falta instalar drivers.
- Solo necesitas Node.js: no hace falta Python ni compilar nada.

## Instalación

1. Instala **Node.js 20 o superior** desde https://nodejs.org (ya lo tienes: v26).
2. Abre PowerShell en la carpeta del proyecto e instala las dependencias:

   ```powershell
   npm install
   ```

3. Abre la app:

   ```powershell
   npm start
   ```

Para comprobar que todo funciona sin abrir la ventana principal, puedes ejecutar `npm run smoke`. Esta prueba importa un tono, lo reproduce y revisa el micrófono y RNNoise.

## Uso

### Soundboards
- Tus soundboards están en la **lista de la izquierda** (*Mis soundboards*). Haz clic en una para abrirla.
- **＋ Nueva soundboard** (debajo de la lista): crea otra con su propio nombre, sonidos e imágenes.
- **Renombrar**: doble clic en el nombre, o el botón **✎**.
- **🎨 Color del nombre**: elige uno de 32 colores. *Restablecer* lo deja en blanco.
- **✕**: elimina la soundboard con sus sonidos. Siempre queda al menos una.
- Los botones 🎨 ✎ ✕ aparecen al pasar el ratón por encima o en la soundboard abierta.
- **＋ Agregar sonidos**: elige uno o varios archivos MP3, WAV, OGG, FLAC, M4A u Opus. También puedes arrastrarlos a la ventana.
- **Clic en la portada**: reproduce el sonido. Otro clic lo detiene. **Esc** detiene todos.
- **Un solo sonido a la vez**: al reproducir uno se detienen los demás. Se puede desactivar en Configuración.
- **⌨**: asigna un atajo de teclado (key bind) a ese sonido. El atajo aparece en la esquina de la portada.
- **🖼**: asigna una imagen a ese sonido. Cada sonido tiene la suya. También puedes **arrastrar una imagen sobre el sonido**. Con **⌫** la quitas.
- **✎**: renombra el sonido. **✕**: lo elimina.
- **Barra de cada sonido**: ajusta su volumen individual.
- **Barra superior**: volumen general del soundboard, más dos interruptores:
  - **Oír en mis audífonos**: tú escuchas el sonido.
  - **Enviar a la salida virtual**: los demás lo escuchan (ver la sección sobre el cable virtual).

Los sonidos y las imágenes se **copian** a `%APPDATA%\GALLETITA\library`, así que puedes borrar o mover los originales. Las soundboards, sus sonidos y todos los ajustes se guardan en `%APPDATA%\GALLETITA\library.json` y se conservan al cerrar la app. Los sonidos de la versión anterior (cuando se llamaba Erome sound o Resonar) se copian solos la primera vez a la soundboard «Principal».

### Qué escuchas (monitoreo)
- **Resultado final** (por defecto): la app escucha el propio cable virtual («CABLE Output»), así que oyes exactamente lo que reciben Discord u OBS. Eso incluye tu voz purificada, ecualizada y con volumen, mezclada con el soundboard. Añade algo de latencia, unos 100 ms en total.
- **Mi voz procesada (interno)**: tu voz procesada dentro de la app, con un poco menos de retraso.
- Si el cable deja de pasar audio, aparece un aviso. VB-CABLE solo deja pasar una de sus dos entradas («CABLE Input» o «CABLE In 16ch»): la primera que empieza a sonar. Usa siempre la misma.
- `npm run cabletest` comprueba qué entrada del cable está pasando audio.

### Voz (Voice Volume, Bass, Mid, Treble)
- Son barras de 0 a 100: arrastra sobre ellas, usa la rueda del ratón o escribe el número.
- **Voice Volume**: 50 es el volumen normal y 100 lo duplica.
- **Bass / Mid / Treble**: 50 es neutro, 0 atenúa 12 dB y 100 realza 12 dB.
- El orden de la cadena es: limpieza (GTCRN + RNNoise) → puerta de ruido → EQ → volumen → **limitador**. El limitador evita que se distorsione al subir mucho el volumen o el EQ.

### Configuración (botón ⚙ debajo de «Micrófono activo»)
- **Atajos especiales**: Detener, Iniciar, Pausar/reanudar, Sonido anterior, Sonido siguiente y Silenciar micrófono. Haz clic en una fila y pulsa la tecla o la combinación; ✕ quita el atajo.
- **Atajos de sonidos**: la lista de todos los sonidos de todas las soundboards, con su atajo.
- **Qué atajos funcionan en todo Windows** (por ejemplo, dentro de un juego): los que llevan Ctrl, Alt o Win, las teclas F1–F24, el teclado numérico y las teclas multimedia. Las teclas sueltas (letras, flechas) solo funcionan con la ventana de la app activa, para no bloquear tu teclado.
- Si un atajo ya estaba asignado a otra cosa, se le quita a la anterior y la app te avisa.

### Micrófono y dispositivos
- **Entrada · Micrófono**: tu micrófono físico.
  > Si tienes Voicemod instalado, el "Predeterminado de Windows" puede ser *Micrófono (Voicemod)*. Elige tu micrófono real, por ejemplo *Micrófono (Usb Audio Device)*.
- **Salida · Audífonos**: donde escuchas tú el soundboard y el monitoreo.
- **Salida virtual**: el cable virtual que otras apps usarán como micrófono.
- **Silenciar** (con el botón de la barra lateral o con un atajo de Configuración). El medidor sigue moviéndose aunque el micrófono esté silenciado, para que veas que te capta.
- **Monitoreo**: escucharte en los audífonos. Usa audífonos para que no se acople.
- **Omitir el procesamiento de audio del sistema** (en Dispositivos, activado por defecto): pide el micrófono sin la supresión, la cancelación de eco ni la ganancia automática de Windows o de Chromium, para que solo actúe la purificación de la app.
  - Debajo, la app indica si Windows aplica efectos (mejoras de audio) a tu micrófono; los lee del registro.
  - Si los aplica, desactívalos en *Configuración › Sistema › Sonido › (tu micrófono) › Mejoras de audio*.
- **Puerta de ruido** (sección propia): silencia los momentos en que no hablas.
  - **Medidor**: la barra es tu nivel y la línea roja es el umbral. También indica si la puerta está *Abierta* o *Cerrada*.
  - **Umbral**: nivel por encima del cual se abre. Si se cortan palabras, bájalo (más negativo).
  - **Reducción**: cuánto baja el volumen con la puerta cerrada (0 a −80 dB).
  - **Liberación**: cuánto tarda en cerrarse cuando dejas de hablar.
  - **Calibrar automáticamente**: quédate 2 s en silencio y la app coloca el umbral un poco por encima de tu ruido de fondo.
- **Supresor de ruido**: tiene dos modos.
  - **Purificación máxima** (por defecto): la voz pasa por dos redes neuronales seguidas, **GTCRN** y luego **RNNoise**. Después vienen una puerta de ruido suave y filtros contra el viento (graves) y el siseo (agudos). Añade unos 45 ms.
  - **Ligero**: solo RNNoise, unos 13 ms.
  - Con el supresor activo, el monitoreo te deja oírte ya limpio.
  - `npm run diag` mide el ruido de tu micrófono antes y después de cada etapa.

### Chat en vivo (Social Stream Ninja)
Lee en voz alta los comentarios de tu stream (Twitch, YouTube, Kick…).
1. En Social Stream Ninja, activa la fuente de tu chat.
2. En **Global settings and tools › Mechanics**, activa **Enable remote API control of extension** y **Send chat messages to API server**.
3. Copia tu **Session ID**. Aparece en el menú de la extensión, o en el enlace del dock después de `?session=`.
4. En GALLETITA, ve a **Chat en vivo**, pega el Session ID y activa **Conectar al chat**. La app se conecta a `wss://io.socialstream.ninja` (canal 4) y se reconecta sola si se corta.

Opciones:
- Voz de Windows (por ejemplo, *Microsoft Sabina/Raul – Spanish*), velocidad y volumen.
- Decir el nombre.
- Ignorar comandos «!», bots y links.
- Largo máximo por mensaje.
- Máximo de mensajes en espera, para que la lectura no se atrase.
- **Saltar / callar** el comentario actual. También se puede asignar un atajo en Configuración.

La voz sale por la salida predeterminada de Windows. El Session ID es privado y solo se guarda en tu PC.

## Para que Discord, OBS, juegos, etc. te escuchen (cable de audio virtual)

Un programa normal no puede crear un micrófono nuevo en Windows; para eso hace falta un driver. La solución estándar y gratuita es **VB-CABLE**:

1. Descárgalo de https://vb-audio.com/Cable/. Descomprímelo y ejecuta `VBCABLE_Setup_x64.exe` **como administrador**. Luego reinicia el PC.
   (Parece que en tu equipo **ya está instalado**: la app detectó *CABLE Input / CABLE Output*.)
2. En GALLETITA, ve a **Micrófono y dispositivos → Salida virtual** y elige **CABLE Input (VB-Audio Virtual Cable)**. La primera vez se elige solo si lo detecta.
3. Deja activado **Enviar mi voz a la salida virtual**, y en el Soundboard deja activado **Enviar a la salida virtual**.
4. En Discord, OBS, Zoom, el juego, etc., elige **CABLE Output (VB-Audio Virtual Cable)** como micrófono o dispositivo de entrada.
5. Recomendado para Discord: en *Voz y vídeo*, desactiva su propia supresión de ruido y la de eco, para que no peleen con las de GALLETITA.

Resultado: los demás oyen tu voz ya procesada (EQ y supresor) mezclada con el soundboard. Tú oyes el soundboard en tus audífonos, y tu voz solo si activas el monitoreo.

> ⚠ No elijas *CABLE Input* como salida de audífonos, ni *CABLE Output* como micrófono de GALLETITA: crearías un bucle.

## Estructura

```
main.js               Proceso principal: ventana, protocolo app://, biblioteca en disco, diálogos
preload.js            API segura expuesta a la interfaz
renderer/index.html   Interfaz
renderer/styles.css   Estilos
renderer/app.js       Lógica de la interfaz y persistencia
renderer/audio-engine.js  Grafo de audio: cadena del micrófono, buses, soundboard
```

## Limitaciones conocidas y siguientes pasos

- La latencia del micrófono pasando por el cable virtual suele ser de 20–40 ms.
- No hay efectos de cambio de voz (pitch, robot…). El grafo está preparado para añadirlos.
- Para crear un `.exe` instalable se puede añadir `electron-builder`.
