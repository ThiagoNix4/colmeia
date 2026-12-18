// Correções de runtime para o @xterm/addon-webgl 0.19 com xterm 6.
//
// Três defeitos fazem o renderer WebGL divergir do DOM com a fonte do terminal
// (FiraCode Nerd Font Mono a 14px tem avanço fracionário: 8,4px por célula):
//
// 1. TextureAtlas monta o font do canvas como `${fontStyle} ${fontWeight} ...`;
//    em células não-itálico fontStyle é '', então a string começa com espaço
//    (" normal 14px ..."). O Chromium rejeita esse shorthand e o canvas 2D fica
//    no default "10px sans-serif": o texto do WebGL sai menor e espaçado.
// 2. WebglRenderer._updateDimensions faz Math.floor(charSize.width * dpr),
//    enquanto o DomRenderer mantém a largura fracionária. Com 8,4px o WebGL
//    fecha a célula em 8px (grade ~5% mais estreita, linhas terminando antes).
// 3. Com a grade fracionária que casa com o DOM (col × 8,4), os quads de glifo
//    e retângulos ficam em x fracionário. O atlas é amostrado com filtragem
//    linear (e mipmaps): pixels vizinhos à borda do glifo misturam o glifo com
//    o texel transparente/do vizinho, e quadros de células customGlyphs
//    (blocos, box drawing, Powerline) que deveriam encostar ficam com faixas
//    de fundo entre eles (frestas cinza-claras e marcas periódicas no ─).
//
// A correção replica a medição do DomRenderer (célula fracionária + backing
// store inteiro), corrige a atribuição de font do canvas do atlas e encaixa a
// grade no pixel de dispositivo: a célula i ocupa [round(i*w), round((i+1)*w))
// (largura 8 ou 9 px, sem vão nem sobreposição) tanto nos glifos quanto nos
// retângulos de fundo. O atlas usa largura inteira par e <= célula (a junção
// em metade de célula dos blocos customGlyphs fica em pixel inteiro, e a
// escala dos glifos custom é só 1:1/ampliação) e os glifos customGlyphs são
// redimensionados horizontalmente da largura do atlas para a largura encaixada
// da célula. O filtro do atlas fica NEAREST: os glifos de texto já ficam 1:1
// em pixels inteiros (centro de texel = centro de pixel), então a amostragem é
// idêntica à linear; nos glifos customGlyphs ampliados (ex.: 8->9, 10->11,
// 12->13px) o NEAREST evita misturar o texel vizinho do atlas/mipmap nas
// bordas, que criava uma coluna semitransparente na junção entre células.
// Se a API interna do addon mudar, patchWebglRenderer retorna false e o card
// cai no renderer DOM.

type CanvasFontDescriptor = {
  get: (this: CanvasRenderingContext2D) => string
  set: (this: CanvasRenderingContext2D, value: string) => void
}

type RasterizedGlyph = {
  offset: { x: number; y: number }
  size: { x: number; y: number }
}

type AtlasLike = {
  _config: { deviceCellWidth: number; deviceCharWidth: number; customGlyphs?: boolean }
  _tmpCtx: CanvasRenderingContext2D
  _pages?: { canvas: { width: number; height: number }; version: number }[]
  clearTexture?: () => void
  getRasterizedGlyph?: (
    code: number,
    bg: number,
    fg: number,
    ext: number,
    restrictToCellHeight: boolean,
    domContainer: HTMLElement | undefined
  ) => RasterizedGlyph
  getRasterizedGlyphCombinedChar?: (
    chars: string,
    bg: number,
    fg: number,
    ext: number,
    restrictToCellHeight: boolean,
    domContainer: HTMLElement | undefined
  ) => RasterizedGlyph
}

type DimsLike = {
  css: {
    canvas: { width: number; height: number }
    cell: { width: number; height: number }
  }
  device: {
    canvas: { width: number; height: number }
    cell: { width: number; height: number }
    char: { width: number; height: number; left: number; top: number }
  }
}

type GlyphRendererLike = {
  _atlas?: AtlasLike
  _dimensions: DimsLike
  _terminal: { cols: number; rows: number; element?: HTMLElement }
  _vertices: { attributes: Float32Array; count: number; attributesBuffers: Float32Array[] }
  _bindAtlasPageTexture?: (gl: WebGL2RenderingContext, atlas: AtlasLike, index: number) => void
  _atlasTextures?: { version: number }[]
  updateCell: (
    x: number,
    y: number,
    code: number,
    bg: number,
    fg: number,
    ext: number,
    chars: string,
    width: number,
    lastBg: number
  ) => void
  clear: () => void
}

type RectangleRendererLike = {
  _dimensions: DimsLike
  _addRectangle: (
    array: Float32Array,
    offset: number,
    x1: number,
    y1: number,
    width: number,
    height: number,
    r: number,
    g: number,
    b: number,
    a: number
  ) => void
}

type RendererLike = {
  _devicePixelRatio: number
  _charSizeService: { width: number; height: number }
  _optionsService: { rawOptions: { lineHeight: number; letterSpacing: number } }
  _terminal: { cols: number; rows: number }
  dimensions: DimsLike
  _charAtlas?: AtlasLike
  _glyphRenderer?: { value?: GlyphRendererLike }
  _rectangleRenderer?: { value?: RectangleRendererLike }
  _updateDimensions: () => void
  _refreshCharAtlas: (this: RendererLike) => void
  handleResize: (cols: number, rows: number) => void
}

const INDICES_PER_CELL = 11
const trimmedContexts = new WeakSet<object>()
const patchedRenderers = new WeakSet<object>()
const patchedGlyphRenderers = new WeakSet<object>()
const patchedRectangleRenderers = new WeakSet<object>()

function trimCanvasFont(ctx: CanvasRenderingContext2D): boolean {
  if (trimmedContexts.has(ctx)) return true
  const proto = Object.getPrototypeOf(ctx) as object | null
  const desc = proto ? (Object.getOwnPropertyDescriptor(proto, 'font') as CanvasFontDescriptor | undefined) : undefined
  if (!desc || typeof desc.get !== 'function' || typeof desc.set !== 'function') return false
  try {
    Object.defineProperty(ctx, 'font', {
      configurable: true,
      get(this: CanvasRenderingContext2D) {
        return desc.get.call(this)
      },
      set(this: CanvasRenderingContext2D, value: string) {
        desc.set.call(this, String(value).trim())
      }
    })
    trimmedContexts.add(ctx)
    return true
  } catch {
    return false
  }
}

function patchAtlas(renderer: RendererLike): boolean {
  const atlas = renderer._charAtlas
  if (!atlas || !atlas._config || !atlas._tmpCtx) return false
  if (!trimCanvasFont(atlas._tmpCtx)) return false
  // Largura inteira, par e <= largura da célula: os blocos customGlyphs juntam
  // retângulos em metade da célula (x = 4/8). Com largura ímpar (ex.: 9) essa
  // junção cai no centro de um pixel e dois fillRect sobrepostos deixam uma
  // coluna mais escura dentro do bloco; com largura par a junção é inteira.
  // Ficando <= largura encaixada (floor par), a escala dos glifos custom é só
  // 1:1/ampliação; com NEAREST nenhuma coluna do glifo é pulada.
  const width = Math.max(2, Math.floor(renderer.dimensions.device.cell.width / 2) * 2)
  if (atlas._config.deviceCellWidth !== width || atlas._config.deviceCharWidth !== width) {
    atlas._config.deviceCellWidth = width
    atlas._config.deviceCharWidth = width
    atlas.clearTexture?.()
  }
  return true
}

// Caracteres desenhados por CustomGlyphs.ts (blockElementDefinitions,
// patternCharacterDefinitions, boxDrawingDefinitions e powerlineDefinitions).
function isCustomGlyph(chars: string): boolean {
  if (!chars) return false
  const cp = chars.codePointAt(0)
  if (cp === undefined) return false
  // Só conta como glifo custom se chars for o próprio code point (sem combinantes).
  const expectedLength = cp > 0xFFFF ? 2 : 1
  if (chars.length !== expectedLength) return false
  return (
    (cp >= 0x2500 && cp <= 0x259f) ||
    cp === 0xe0a0 ||
    cp === 0xe0a1 ||
    cp === 0xe0a2 ||
    (cp >= 0xe0b0 && cp <= 0xe0bf) ||
    (cp >= 0x1fb70 && cp <= 0x1fb8b) ||
    (cp >= 0x1fb95 && cp <= 0x1fb97)
  )
}

function snappedCellStart(x: number, cellWidth: number): number {
  return Math.round(x * cellWidth)
}

function patchGlyphRenderer(renderer: RendererLike, glyphRenderer: GlyphRendererLike): boolean {
  if (patchedGlyphRenderers.has(glyphRenderer)) return true
  if (
    !glyphRenderer._vertices ||
    !(glyphRenderer._vertices.attributes instanceof Float32Array) ||
    !Array.isArray(glyphRenderer._vertices.attributesBuffers) ||
    !glyphRenderer._dimensions ||
    !glyphRenderer._terminal ||
    typeof glyphRenderer.updateCell !== 'function' ||
    typeof glyphRenderer.clear !== 'function' ||
    typeof glyphRenderer._bindAtlasPageTexture !== 'function' ||
    !Array.isArray(glyphRenderer._atlasTextures) ||
    !renderer._charAtlas ||
    !renderer._charAtlas._config ||
    !renderer._charAtlas._tmpCtx ||
    typeof renderer._charAtlas.getRasterizedGlyph !== 'function' ||
    typeof renderer._charAtlas.getRasterizedGlyphCombinedChar !== 'function'
  ) {
    return false
  }

  const origUpdateCell = glyphRenderer.updateCell
  const origClear = glyphRenderer.clear

  glyphRenderer.clear = function (this: GlyphRendererLike) {
    origClear.call(this)
    const dims = this._dimensions
    const term = this._terminal
    const attrs = this._vertices?.attributes
    if (!dims || !term || !attrs) return
    const cols = term.cols
    const rows = term.rows
    const canvasWidth = dims.device.canvas.width
    const cellWidth = dims.device.cell.width
    if (!cols || !rows || !canvasWidth || !cellWidth) return
    let i = 0
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        attrs[i + 9] = snappedCellStart(x, cellWidth) / canvasWidth
        attrs[i + 10] = y / rows
        i += INDICES_PER_CELL
      }
    }
  }

  glyphRenderer.updateCell = function (
    this: GlyphRendererLike,
    x: number,
    y: number,
    code: number,
    bg: number,
    fg: number,
    ext: number,
    chars: string,
    width: number,
    lastBg: number
  ) {
    origUpdateCell.call(this, x, y, code, bg, fg, ext, chars, width, lastBg)
    if (!isCustomGlyph(chars)) return
    const atlas = this._atlas
    const dims = this._dimensions
    const term = this._terminal
    const attrs = this._vertices?.attributes
    if (!atlas || !dims || !term || !attrs) return
    if (atlas._config.customGlyphs === false) return
    const atlasCellWidth = atlas._config.deviceCellWidth
    if (!atlasCellWidth) return

    let glyph: RasterizedGlyph | undefined
    try {
      if (chars.length > 1) {
        glyph = atlas.getRasterizedGlyphCombinedChar?.(chars, bg, fg, ext, false, term.element)
      } else {
        glyph = atlas.getRasterizedGlyph?.(code, bg, fg, ext, false, term.element)
      }
    } catch {
      return
    }
    if (!glyph || !glyph.size || glyph.size.x <= 0) return

    const cellWidth = dims.device.cell.width
    const canvasWidth = dims.device.canvas.width
    if (!cellWidth || !canvasWidth) return
    const snappedWidth = snappedCellStart(x + 1, cellWidth) - snappedCellStart(x, cellWidth)
    if (snappedWidth <= 0) return
    const scale = snappedWidth / atlasCellWidth

    // Reproduz o recorte à esquerda do GlyphRenderer quando o fundo muda.
    const leftCellPadding = Math.floor((dims.device.cell.width - dims.device.char.width) / 2)
    const clipped = bg !== lastBg && glyph.offset.x > leftCellPadding ? glyph.offset.x - leftCellPadding : 0

    const i = (y * term.cols + x) * INDICES_PER_CELL
    if (i < 0 || i + 3 > attrs.length) return
    // O quad é posicionado relativo ao início encaixado da célula (a_cellpos).
    // Escala a geometria do glifo do atlas (largura par) para a largura
    // encaixada da célula; o recorte de texcoord feito pelo original continua
    // válido pois a escala é uniforme na largura.
    const relLeft = (-glyph.offset.x + clipped) * scale + dims.device.char.left
    const scaledWidth = Math.max(0, glyph.size.x - clipped) * scale
    attrs[i] = relLeft
    attrs[i + 2] = scaledWidth / canvasWidth
  }

  // O addon gera mipmaps e deixa o filtro padrão (linear/mipmap). Os quads
  // encaixados são 1:1 em pixels inteiros (texto) ou escalados alguns pct
  // (customGlyphs): NEAREST mantém o texto idêntico ao 1:1 e, nos blocos
  // escalados, pega sempre um texel do próprio glifo (sem sangrar o vizinho
  // do atlas nem misturar níveis de mip).
  const origBindAtlasPageTexture = glyphRenderer._bindAtlasPageTexture
  glyphRenderer._bindAtlasPageTexture = function (this: GlyphRendererLike, gl: WebGL2RenderingContext, atlas: AtlasLike, index: number) {
    origBindAtlasPageTexture.call(this, gl, atlas, index)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
  }
  for (const texture of glyphRenderer._atlasTextures) texture.version = -1

  patchedGlyphRenderers.add(glyphRenderer)
  // Reaplica a posição encaixada das células já alocadas (ex.: context restore).
  try {
    glyphRenderer.clear()
  } catch {
    /* segue o fluxo; o próximo clear/handleResize recalcula */
  }
  return true
}

function patchRectangleRenderer(renderer: RendererLike, rectangleRenderer: RectangleRendererLike): boolean {
  if (patchedRectangleRenderers.has(rectangleRenderer)) return true
  if (!rectangleRenderer._dimensions || typeof rectangleRenderer._addRectangle !== 'function') return false
  const origAddRectangle = rectangleRenderer._addRectangle
  rectangleRenderer._addRectangle = function (
    this: RectangleRendererLike,
    array: Float32Array,
    offset: number,
    x1: number,
    y1: number,
    width: number,
    height: number,
    r: number,
    g: number,
    b: number,
    a: number
  ) {
    const snappedLeft = Math.round(x1)
    const snappedRight = Math.round(x1 + width)
    return origAddRectangle.call(this, array, offset, snappedLeft, y1, snappedRight - snappedLeft, height, r, g, b, a)
  }
  patchedRectangleRenderers.add(rectangleRenderer)
  return true
}

function ensureRenderersPatched(renderer: RendererLike): boolean {
  const glyphRenderer = renderer._glyphRenderer?.value
  const rectangleRenderer = renderer._rectangleRenderer?.value
  if (!glyphRenderer || !rectangleRenderer) return false
  if (!patchGlyphRenderer(renderer, glyphRenderer)) return false
  if (!patchRectangleRenderer(renderer, rectangleRenderer)) return false
  return true
}

export function patchWebglRenderer(term: { cols: number; rows: number; refresh(start: number, end: number): void }): boolean {
  const renderer = ((term as unknown as { _core?: { _renderService?: { _renderer?: { value?: RendererLike } } } })._core?._renderService?._renderer?.value) as RendererLike | undefined
  if (
    !renderer ||
    !renderer._charSizeService ||
    !renderer._optionsService ||
    !renderer._terminal ||
    !renderer.dimensions ||
    !renderer._glyphRenderer?.value ||
    !renderer._rectangleRenderer?.value ||
    typeof renderer._updateDimensions !== 'function' ||
    typeof renderer._refreshCharAtlas !== 'function' ||
    typeof renderer.handleResize !== 'function'
  ) {
    return false
  }

  if (!patchedRenderers.has(renderer)) {
    renderer._updateDimensions = function (this: RendererLike) {
      const cs = this._charSizeService
      if (!cs.width || !cs.height) return
      const dpr = this._devicePixelRatio
      const opts = this._optionsService.rawOptions
      const dims = this.dimensions
      const t = this._terminal
      const spacing = Math.round(opts.letterSpacing || 0)
      const charHeight = Math.ceil(cs.height * dpr)
      const cellHeight = Math.floor(charHeight * opts.lineHeight)
      const cssCanvasWidth = Math.round((cs.width * dpr + spacing) * t.cols / dpr)
      const cssCanvasHeight = Math.round(cellHeight * t.rows / dpr)

      dims.css.canvas.width = cssCanvasWidth
      dims.css.canvas.height = cssCanvasHeight
      dims.css.cell.width = cssCanvasWidth / t.cols
      dims.css.cell.height = cssCanvasHeight / t.rows

      dims.device.canvas.width = Math.max(1, Math.round(cssCanvasWidth * dpr))
      dims.device.canvas.height = Math.max(1, Math.round(cssCanvasHeight * dpr))
      dims.device.cell.width = dims.device.canvas.width / t.cols
      dims.device.cell.height = dims.device.canvas.height / t.rows
      dims.device.char.width = dims.device.cell.width
      dims.device.char.height = charHeight
      dims.device.char.top = opts.lineHeight === 1 ? 0 : Math.round((cellHeight - charHeight) / 2)
      dims.device.char.left = Math.floor(spacing / 2)
    }

    const origRefreshCharAtlas = renderer._refreshCharAtlas
    renderer._refreshCharAtlas = function (this: RendererLike) {
      const result = origRefreshCharAtlas.apply(this)
      if (!patchAtlas(this)) return result
      ensureRenderersPatched(this)
      return result
    }

    patchedRenderers.add(renderer)
  }

  // Patcha os renderers de glifo/retângulo antes do resize para que o clear()
  // já preencha a posição encaixada das células.
  if (!ensureRenderersPatched(renderer)) return false

  // Recalcula dimensões e recria o atlas já com as correções.
  renderer.handleResize(term.cols, term.rows)
  if (!patchAtlas(renderer)) return false
  if (!ensureRenderersPatched(renderer)) return false
  term.refresh(0, term.rows - 1)

  // Garante que a grade WebGL bate com a medição CSS do xterm (DOM).
  const cs = renderer._charSizeService
  const dpr = renderer._devicePixelRatio
  const spacing = Math.round(renderer._optionsService.rawOptions.letterSpacing || 0)
  const expected = Math.round((cs.width * dpr + spacing) * term.cols / dpr)
  return Math.abs(renderer.dimensions.css.canvas.width - expected) <= 1
}
