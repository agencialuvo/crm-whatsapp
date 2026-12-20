/**
 * «Gota madre»: el loader de LIA. Una gota se estira en cuatro lóbulos, se abre
 * la «C» del isotipo, tiembla y se reabsorbe. Cada fotograma es un campo de
 * distancias (metaballs + la silueta real) pintado en un canvas, así el bucle
 * no tiene cortes: depende solo de la fase 0..1.
 */

/** Silueta de `src/medios/LIA FAVICON.svg` (viewBox 500×500). */
export const SILUETA =
  "M206.35,16.48c49.8-1.25,80.44,52.92,54.84,95.97-14.21,23.9-38.16,24.86-61.13,35.38-77.03,35.25-110.8,142.16-32.38,196.52,66.45,46.06,156.3,23.95,197.16-44.37,6.46-10.8,17.16-34.98,15.21-47.35-4.63-29.42-51.81-14.22-66.91-1.6-16.1,13.45-22.04,36.27-41.22,45.97-26.48,13.39-64.53-3.67-71.32-32.71-5.61-23.98,8.01-54.26,32.46-61.53,34.18-10.16,53.26,18.41,85,16.45,21.37-1.32,43.01-13.37,55.56-30.53,5.37-7.35,9.32-15.82,14.68-23.16,36.44-49.85,115.46-21.28,111.57,40.83-3.36,53.7-52.14,51.65-87.17,75.15-27.77,18.63-51.46,55.31-56.92,88.39-4.95,29.95,9.86,52.46-7.19,82.18-20.26,35.3-64.09,41.27-95.22,16.07-15.69-12.7-19.13-28.33-28.71-44.77-18.14-31.12-62.75-60.94-99.08-63.23-40.8-2.57-77.74,23.15-109.93-14.55-17.8-20.85-20.59-47.43-7.43-71.55,14.23-26.09,36.17-27.09,60.43-37.73,40.3-17.67,76.77-69.15,79.17-113.3,1.87-34.46-12.05-63.71,18.36-90.21,10.64-9.27,25.95-15.95,40.18-16.31Z";

export const DURACION_MS = 3400;
/**
 * Ritmo del ciclo: [milisegundo, fase]. Con el isotipo completo (fase 0.645 a
 * 0.725) la fase casi se detiene: se queda 1,5 s temblando apenas. El regreso
 * a la gota es rápido.
 */
const RITMO = [
  [0, 0],
  [1150, 0.645],
  [2650, 0.725],
  [DURACION_MS, 1],
] as const;
/** Fase en la que se ve el isotipo completo (para «reducir movimiento»). */
export const FASE_ISOTIPO = 0.66;

/** Zona dibujada, en unidades del viewBox: deja margen para el estirón. */
const DESDE = -60;
const ANCHO = 620;
const REJILLA = 372;
/** Lado máximo del canvas: por encima cuesta más por fotograma de lo que se nota. */
const LADO_MAX = 264;

const CENTRO = { x: 245, y: 250 };
const RADIO_GOTA = 108;
/** Los cuatro lóbulos del isotipo: a dónde se proyecta cada uno. */
const LOBULOS = [
  { x: 206, y: 92, r: 68, atraso: 0 },
  { x: 428, y: 208, r: 60, atraso: 0.08 },
  { x: 298, y: 412, r: 64, atraso: 0.03 },
  { x: 78, y: 336, r: 62, atraso: 0.11 },
];

/** Instante en que acaba la pausa con el isotipo completo. */
const FIN_ISOTIPO_MS = RITMO[2][0];

const limitar = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const suave = (a: number, b: number, v: number) => {
  const t = limitar((v - a) / (b - a));
  return t * t * t * (t * (t * 6 - 15) + 10);
};
const mezclar = (a: number, b: number, t: number) => a + (b - a) * t;
/** Unión suave: el «puente líquido» entre dos formas (k = cuánto se estira). */
const unir = (a: number, b: number, k: number) => {
  const h = limitar(0.5 + (0.5 * (b - a)) / k);
  return mezclar(b, a, h) - k * h * (1 - h);
};

/** Distancia euclídea al cuadrado en 1D (Felzenszwalb–Huttenlocher). */
function transformar(f: Float64Array, n: number): Float64Array {
  const out = new Float64Array(n);
  const v = new Int32Array(n);
  const z = new Float64Array(n + 1);
  let k = 0;
  z[0] = -Infinity;
  z[1] = Infinity;
  for (let q = 1; q < n; q++) {
    let s = 0;
    for (;;) {
      const p = v[k]!;
      s = (f[q]! + q * q - (f[p]! + p * p)) / (2 * q - 2 * p);
      if (s > z[k]!) break;
      k--;
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = Infinity;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1]! < q) k++;
    const p = v[k]!;
    out[q] = (q - p) * (q - p) + f[p]!;
  }
  return out;
}

function distancias(dentro: Uint8Array, buscado: number): Float64Array {
  const g = new Float64Array(REJILLA * REJILLA);
  for (let i = 0; i < g.length; i++) g[i] = dentro[i] === buscado ? 0 : 1e9;
  const linea = new Float64Array(REJILLA);
  for (let x = 0; x < REJILLA; x++) {
    for (let y = 0; y < REJILLA; y++) linea[y] = g[y * REJILLA + x]!;
    const r = transformar(linea, REJILLA);
    for (let y = 0; y < REJILLA; y++) g[y * REJILLA + x] = r[y]!;
  }
  for (let y = 0; y < REJILLA; y++) {
    const r = transformar(g.slice(y * REJILLA, (y + 1) * REJILLA), REJILLA);
    g.set(r, y * REJILLA);
  }
  return g;
}

const CELDA = ANCHO / REJILLA;
/** Canales más estrechos que el doble de esto quedan tapados en `lleno`: la «C». */
const CIERRE = 46;

/** Distancia con signo (negativa dentro) a una máscara de un bit, ya suavizada. */
function campoDe(dentro: Uint8Array): Float32Array {
  const aDentro = distancias(dentro, 1);
  const aFuera = distancias(dentro, 0);
  const campo = new Float32Array(REJILLA * REJILLA);
  for (let i = 0; i < campo.length; i++) {
    campo[i] = (dentro[i] ? -(Math.sqrt(aFuera[i]!) - 0.5) : Math.sqrt(aDentro[i]!) - 0.5) * CELDA;
  }
  // Suaviza el escalón de la máscara: bordes limpios.
  return desenfocar(campo, REJILLA, 2);
}

/** Máximo del vecindario (cuadrado), por filas y columnas. */
function dilatar(origen: Float32Array, radio: number): Float32Array {
  let actual = origen;
  for (const [paso, salto] of [[1, REJILLA], [REJILLA, 1]] as const) {
    const out = new Float32Array(REJILLA * REJILLA);
    for (let l = 0; l < REJILLA; l++) {
      for (let i = 0; i < REJILLA; i++) {
        let m = 0;
        for (let j = Math.max(0, i - radio); j <= Math.min(REJILLA - 1, i + radio); j++) {
          m = Math.max(m, actual[l * salto + j * paso]!);
        }
        out[l * salto + i * paso] = m;
      }
    }
    actual = out;
  }
  return actual;
}

let cacheIsotipo: { marca: Float32Array; lleno: Float32Array; ancho: Float32Array } | null = null;

/** El isotipo y su versión con la «C» tapada. Se calculan una vez. */
function camposIsotipo() {
  if (cacheIsotipo) return cacheIsotipo;
  const lienzo = document.createElement("canvas");
  lienzo.width = lienzo.height = REJILLA;
  const ctx = lienzo.getContext("2d", { willReadFrequently: true })!;
  const escala = REJILLA / ANCHO;
  ctx.setTransform(escala, 0, 0, escala, -DESDE * escala, -DESDE * escala);
  ctx.fill(new Path2D(SILUETA));
  const alfa = ctx.getImageData(0, 0, REJILLA, REJILLA).data;
  const dentro = new Uint8Array(REJILLA * REJILLA);
  for (let i = 0; i < dentro.length; i++) dentro[i] = alfa[i * 4 + 3]! > 127 ? 1 : 0;
  const marca = campoDe(dentro);
  // Cierre morfológico (engordar y volver a adelgazar): tapa el hueco sin salirse del contorno.
  const gordo = Uint8Array.from(marca, (d) => (d < CIERRE ? 1 : 0));
  const alBorde = distancias(gordo, 0);
  const tapado = Uint8Array.from(alBorde, (d2, i) => (dentro[i] || Math.sqrt(d2) * CELDA > CIERRE ? 1 : 0));
  const lleno = campoDe(tapado);
  // Medio ancho de la «C» en cada tramo: con él, todos se abren a la vez.
  const canal = Float32Array.from(marca, (d, i) => (lleno[i]! < 0 ? Math.max(0, d) : 0));
  const ancho = desenfocar(dilatar(canal, Math.round(36 / CELDA)), REJILLA, 5);
  cacheIsotipo = { marca, lleno, ancho };
  return cacheIsotipo;
}

function muestrear(campo: Float32Array, x: number, y: number): number {
  const u = Math.min(REJILLA - 1.001, Math.max(0, ((x - DESDE) / ANCHO) * REJILLA - 0.5));
  const v = Math.min(REJILLA - 1.001, Math.max(0, ((y - DESDE) / ANCHO) * REJILLA - 0.5));
  const i = u | 0;
  const j = v | 0;
  const fu = u - i;
  const k = j * REJILLA + i;
  const arriba = mezclar(campo[k]!, campo[k + 1]!, fu);
  const abajo = mezclar(campo[k + REJILLA]!, campo[k + REJILLA + 1]!, fu);
  return mezclar(arriba, abajo, v - j);
}

/** Desenfoque de caja separable: quita aristas del relieve antes de iluminar. */
function desenfocar(origen: Float32Array, n: number, radio: number): Float32Array {
  let actual = origen;
  for (const [paso, salto] of [[1, n], [n, 1]] as const) {
    const out = new Float32Array(n * n);
    for (let l = 0; l < n; l++) {
      const base = l * salto;
      let suma = 0;
      for (let i = -radio; i <= radio; i++) suma += actual[base + Math.min(n - 1, Math.max(0, i)) * paso]!;
      for (let i = 0; i < n; i++) {
        out[base + i * paso] = suma / (2 * radio + 1);
        suma +=
          actual[base + Math.min(n - 1, i + radio + 1) * paso]! -
          actual[base + Math.max(0, i - radio) * paso]!;
      }
    }
    actual = out;
  }
  return actual;
}

/** Pinta un fotograma. `fase` 0 y 1 son idénticas. */
export function pintarGota(ctx: CanvasRenderingContext2D, lado: number, fase: number): void {
  const isotipo = camposIsotipo();
  const t = fase - Math.floor(fase);
  const giro = t * Math.PI * 2;

  // Brote (0.08→0.44), isotipo completo (≈0.58→0.74) y regreso (→0.96).
  const salida = LOBULOS.map((l) =>
    Math.min(suave(0.08 + l.atraso * 0.5, 0.4 + l.atraso * 0.5, t), 1 - suave(0.78 + l.atraso * 0.4, 0.95, t)),
  );
  // Primero el fluido toma el contorno exterior y después se abre la «C».
  const forma = Math.min(suave(0.32, 0.53, t), 1 - suave(0.77, 0.9, t));
  const hueco = Math.min(suave(0.4, 0.6, t), 1 - suave(0.73, 0.85, t));
  const estiron = salida.reduce((a, b) => a + b, 0) / 4;
  const radio = RADIO_GOTA - 30 * estiron;
  // La gota respira y vibra cuando está sola.
  const latido = 5 * Math.sin(giro * 3) * (1 - estiron);
  const agita = 1.4 + 2 * suave(0.55, 0.65, t) * (1 - suave(0.72, 0.82, t));

  const gotas = LOBULOS.map((l, i) => {
    const e = salida[i]!;
    // Pequeño rebote elástico al llegar.
    const rebote = 1 + 0.07 * Math.sin(Math.PI * suave(0.3, 0.55, t)) * e;
    return {
      x: CENTRO.x + (l.x - CENTRO.x) * e * rebote,
      y: CENTRO.y + (l.y - CENTRO.y) * e * rebote,
      r: mezclar(radio * 0.55, l.r, e),
      // Puente líquido hasta el centro: se adelgaza al estirarse, sin cortarse.
      puente: mezclar(radio * 0.6, 30, e),
    };
  });

  const n = lado;
  const px = ANCHO / n;
  const campo = new Float32Array(n * n);
  const corte = hueco > 0 ? new Float32Array(n * n).fill(-1e3) : null;
  const ondaX = Float32Array.from({ length: n }, (_, i) => Math.sin((DESDE + (i + 0.5) * px) * 0.028 + giro * 4));
  for (let j = 0; j < n; j++) {
    const y = DESDE + (j + 0.5) * px;
    const ondaY = agita * Math.sin(y * 0.031 - giro * 3);
    for (let i = 0; i < n; i++) {
      const x = DESDE + (i + 0.5) * px;
      const dx = x - CENTRO.x;
      const dy = y - CENTRO.y;
      const lejos = Math.sqrt(dx * dx + dy * dy);
      let liquido = lejos - radio - latido;
      let hilo = Infinity;
      for (const g of gotas) {
        const gx = x - g.x;
        const gy = y - g.y;
        liquido = unir(liquido, Math.sqrt(gx * gx + gy * gy) - g.r, 74);
        const bx = g.x - CENTRO.x;
        const by = g.y - CENTRO.y;
        const h = limitar((dx * bx + dy * by) / (bx * bx + by * by || 1));
        const cx = dx - bx * h;
        const cy = dy - by * h;
        const seg = Math.sqrt(cx * cx + cy * cy);
        liquido = unir(liquido, seg - g.puente, 34);
        hilo = Math.min(hilo, seg);
      }
      let d = liquido;
      if (forma > 0) {
        const lleno = muestrear(isotipo.lleno, x, y);
        d = mezclar(liquido, lleno, forma);
        if (corte) {
          // Una rendija por el medio de la «C», proporcional a su ancho en cada tramo.
          const marca = muestrear(isotipo.marca, x, y);
          const ancho = Math.max(marca, muestrear(isotipo.ancho, x, y));
          const rendija =
            marca - (ancho * 1.06 + 1) * (1 - hueco) - 30 * (1 - suave(0, 0.2, hueco));
          corte[j * n + i] = Math.min(rendija, 8 - lleno) + ondaX[i]! * ondaY;
        }
        // Un hilo de fluido sostiene cada lóbulo hasta que la marca ya los une.
        d = unir(d, hilo - (28 - 108 * forma ** 6), 22);
      }
      d += ondaX[i]! * ondaY;
      campo[j * n + i] = d;
    }
  }

  // Tensión superficial: redondea las esquinas solo mientras el fluido cambia de forma.
  const tension = Math.round((11 / px) * Math.sin(Math.PI * forma));
  const superficie = tension > 0 ? desenfocar(campo, n, tension) : campo;
  // El relieve toma la rendija poco a poco: así no asoma un surco antes de abrirse.
  let sombreado = superficie;
  if (corte) {
    const peso = suave(0.15, 0.55, hueco);
    sombreado = Float32Array.from(superficie);
    for (let k = 0; k < superficie.length; k++) {
      const cortada = Math.max(superficie[k]!, corte[k]!);
      sombreado[k] = mezclar(superficie[k]!, cortada, peso);
      superficie[k] = cortada;
    }
  }
  const relieve = desenfocar(sombreado, n, Math.max(1, Math.round(11 / px)));
  const imagen = ctx.createImageData(n, n);
  const p = imagen.data;
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const k = j * n + i;
      const d = superficie[k]!;
      const alfa = limitar(0.5 - d / px);
      if (alfa === 0) continue;
      const gx = (relieve[j * n + Math.min(n - 1, i + 1)]! - relieve[j * n + Math.max(0, i - 1)]!) / (2 * px);
      const gy = (relieve[Math.min(n - 1, j + 1) * n + i]! - relieve[Math.max(0, j - 1) * n + i]!) / (2 * px);
      // Bisel redondeado: cerca del borde la superficie se inclina.
      const hondo = limitar(-relieve[k]! / 46);
      const inclina = (1 - hondo) * (1 - hondo * 0.3);
      const largo = Math.hypot(gx, gy) || 1;
      const nx = (gx / largo) * inclina * 0.92;
      const ny = (gy / largo) * inclina * 0.92;
      const nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny));
      const luz = -0.45 * nx - 0.62 * ny + 0.64 * nz;
      const medio = limitar(-0.25 * nx - 0.34 * ny + 0.906 * nz);
      const brillo = Math.pow(medio, 38) * 0.6 * (1 - hondo * 0.75);
      const reflejo = Math.pow(limitar(0.55 * nx + 0.75 * ny), 3) * 0.5;
      const sombra = 0.9 + 0.17 * limitar(luz + 0.2);
      // Degradado de la marca: #10b981 → #07867c, con reflejo turquesa abajo.
      const g = limitar((DESDE + i * px - 98 + (DESDE + j * px - 101)) / 606);
      let r = mezclar(16, 7, g) * sombra;
      let v = mezclar(185, 134, g) * sombra;
      let a = mezclar(129, 124, g) * sombra;
      r = mezclar(r, 94, reflejo);
      v = mezclar(v, 234, reflejo);
      a = mezclar(a, 212, reflejo);
      p[k * 4] = mezclar(r, 255, brillo);
      p[k * 4 + 1] = mezclar(v, 255, brillo);
      p[k * 4 + 2] = mezclar(a, 255, brillo);
      p[k * 4 + 3] = alfa * 255;
    }
  }
  ctx.putImageData(imagen, 0, 0);
}

/** Velocidad en cada punto del ritmo (media armónica: sin tirones ni retrocesos). */
function pendiente(i: number): number {
  const tramo = (k: number) => {
    const [t0, f0] = RITMO[k]!;
    const [t1, f1] = RITMO[k + 1]!;
    return (f1 - f0) / (t1 - t0);
  };
  const tramos = RITMO.length - 1;
  const antes = tramo((i + tramos - 1) % tramos);
  const despues = tramo(i % tramos);
  return (2 * antes * despues) / (antes + despues);
}

/** Fase 0..1 que toca en un instante del bucle (curva suave por los puntos de RITMO). */
export function faseEn(ms: number): number {
  const t = ms % DURACION_MS;
  let i = 0;
  while (t >= RITMO[i + 1]![0]) i++;
  const [t0, f0] = RITMO[i]!;
  const [t1, f1] = RITMO[i + 1]!;
  const h = t1 - t0;
  const u = (t - t0) / h;
  return (
    f0 * (1 + 2 * u) * (1 - u) ** 2 +
    h * pendiente(i) * u * (1 - u) ** 2 +
    f1 * u * u * (3 - 2 * u) +
    h * pendiente(i + 1) * u * u * (u - 1)
  );
}

/** Lo que se ve el isotipo quieto antes de dar por terminado, con «reducir movimiento». */
const QUIETO_MS = 800;

/**
 * Arranca el bucle en el canvas; devuelve la función que lo detiene. Con `alTerminar` no es un bucle: corre hasta
 * el final de la pausa del isotipo completo, se queda ahí y avisa.
 */
export function animarGota(lienzo: HTMLCanvasElement, tamano: number, alTerminar?: () => void): () => void {
  const ctx = lienzo.getContext("2d");
  if (!ctx) return () => {};
  const lado = Math.min(LADO_MAX, Math.round(tamano * (window.devicePixelRatio || 1)));
  lienzo.width = lienzo.height = lado;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    pintarGota(ctx, lado, FASE_ISOTIPO);
    const t = alTerminar ? setTimeout(alTerminar, QUIETO_MS) : undefined;
    return () => clearTimeout(t);
  }
  let cuadro = 0;
  let inicio: number | null = null;
  const paso = (ahora: number) => {
    inicio ??= ahora;
    const va = ahora - inicio;
    if (alTerminar && va >= FIN_ISOTIPO_MS) {
      pintarGota(ctx, lado, faseEn(FIN_ISOTIPO_MS));
      alTerminar();
      return;
    }
    pintarGota(ctx, lado, faseEn(va));
    cuadro = requestAnimationFrame(paso);
  };
  cuadro = requestAnimationFrame(paso);
  return () => cancelAnimationFrame(cuadro);
}
