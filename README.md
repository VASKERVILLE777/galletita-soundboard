# GALLETITA 🍪

Soundboard y lector del chat del stream para Windows. Es un solo archivo de unos 7 MB, y no se instala.

## Descarga

1. Entra en [**Releases**](https://github.com/VASKERVILLE777/galletita-soundboard/releases/latest) y baja `GALLETITA-Rust-X.Y.Z.exe`.
2. Ábrelo. No hay que instalar nada.

> Windows SmartScreen puede mostrar «Windows protegió su PC» porque el programa no está firmado. Pulsa **Más información → Ejecutar de todas formas**.

Necesita Windows 10 u 11 de 64 bits con WebView2, que Windows 11 ya trae.

**¿Vienes de la GALLETITA 2.0.6 o anterior?** La primera vez que abras esta versión se copian solas tus soundboards y sonidos. La otra app queda igual; no tengas las dos abiertas a la vez. Las salidas de audio hay que elegirlas de nuevo en Configuración.

## Qué hace

- **Soundboards:** crea las que quieras, con nombre, color y orden propios. Arrastra sonidos (MP3, WAV, OGG, FLAC, M4A u Opus) a la ventana.
- **Reproducir:** un clic. **Doble clic** abre el panel de la derecha, para recortar, cambiar el nombre, el volumen, la imagen y el atajo.
- **Vistas:** lista o iconos de varios tamaños, con selección múltiple y orden por nombre o fecha.
- **Grabar audio:** graba lo que suena en el PC y lo guarda en la soundboard «Grabaciones».
- **Descargar audio:** pega el enlace de un vídeo o una canción (YouTube, TikTok, Instagram…), elige la soundboard y se guarda en la mejor calidad que ofrece la página. Hasta 30 minutos, solo con publicaciones que se ven sin iniciar sesión. Descarga solo contenido que tengas derecho a usar.
- **Atajos globales:** funcionan aunque GALLETITA no esté delante.
- **Chat en vivo:** muestra y lee en voz alta el chat de Twitch, Kick, YouTube y TikTok.
- **Apariencia:** seis estilos de vidrio con lluvia animada, que se detiene cuando la ventana no está activa.
- **PhoneBox:** si usas [PhoneBox](https://github.com/ersinkoc/phonebox), GALLETITA crea su página en el teléfono y la mantiene al día.
- **Actualizaciones:** una campana avisa cuando hay una versión nueva y pregunta si quieres actualizar ahora o más tarde.

### Para que te oigan en Discord u OBS

Instala [VB-CABLE](https://vb-audio.com/Cable/) (gratis). En GALLETITA, ve a **Configuración → Dónde suenan los sonidos** y marca **CABLE Input** y tus audífonos. En Discord u OBS elige **CABLE Output** como entrada de audio.

## Tus datos

Tus sonidos y ajustes se guardan solo en tu PC, en `%APPDATA%\GALLETITA Rust`. GALLETITA se conecta a internet para buscar versiones nuevas en este repositorio para leer el chat de los canales que tú pongas y, cuando usas «Descargar audio», para abrir ese enlace. La primera vez que lo usas baja [yt-dlp](https://github.com/yt-dlp/yt-dlp) y [Deno](https://github.com/denoland/deno) (y [ffmpeg](https://github.com/eugeneware/ffmpeg-static) si hace falta) desde GitHub. El control local solo acepta órdenes de tu mismo PC.

## Código

- `rust/`: la versión actual, en Rust con WebView2. La interfaz está en `rust/ui`.
- El resto es la versión anterior, en Electron (hasta la 2.0.6), y la página web.

Para compilarla en Windows, con [Rust](https://rustup.rs) instalado:

```powershell
cd rust
cargo test
cargo build --release
```

El programa queda en `rust\target\release\GALLETITA-Rust.exe`. También se puede compilar desde Linux con `--target x86_64-pc-windows-gnu` y mingw-w64.
