// Standalone Electron reproduction. Uses no Tracebit code, preload or websites.
// Run with node scripts/repro-macos-metal.cjs on macOS.
const assert = require('node:assert/strict')
const electron = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')

if (process.platform !== 'darwin') throw new Error('This diagnostic is for macOS')
if (!process.versions.electron) {
  const color = [Math.random(), Math.random(), Math.random()]
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  for (const label of ['New shader', 'Same shader, fresh profile']) {
    const profile = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'metal-check-'))
    try {
      console.log(label)
      const result = require('node:child_process').spawnSync(
        fs.realpathSync.native(electron),
        [fs.realpathSync.native(__filename), profile, JSON.stringify(color)],
        { env, timeout: 30000, stdio: 'inherit' }
      )
      if (result.error) throw result.error
      assert.equal(result.status, 0)
    } finally {
      fs.rmSync(profile, { recursive: true, force: true })
    }
  }
  return
}

const { app, BrowserWindow } = electron
app.setPath('userData', process.argv[2])
const color = JSON.parse(process.argv[3])
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: {
    sandbox: true, contextIsolation: true, nodeIntegration: false
  } })
  await win.loadURL('about:blank')
  const info = await app.getGPUInfo('complete')
  console.log(process.versions.electron, info.auxAttributes.glRenderer)
  const pixel = await win.webContents.executeJavaScript(`(${draw.toString()})(${JSON.stringify(color)})`)
  console.log('Rendered pixel', pixel)
  for (let i = 0; i < 3; i++) assert.ok(Math.abs(pixel[i] - color[i] * 255) <= 1)
  assert.equal(pixel[3], 255)
  app.quit()
}).catch(error => {
  console.error(error)
  app.exit(1)
})

function draw(rgb) {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 1
  const gl = canvas.getContext('webgl2')
  if (!gl) throw new Error('WebGL2 unavailable')
  const program = gl.createProgram()
  const sources = [
    [gl.VERTEX_SHADER, 'void main(){gl_Position=vec4(0.,0.,0.,1.);gl_PointSize=1.;}'],
    [gl.FRAGMENT_SHADER, 'precision highp float;void main(){gl_FragColor=vec4(' + rgb.join(',') + ',1.);}']
  ]
  for (const [kind, source] of sources) {
    const shader = gl.createShader(kind)
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
  }
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program))
  gl.useProgram(program)
  gl.drawArrays(gl.POINTS, 0, 1)
  const pixel = new Uint8Array(4)
  gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel)
  if (gl.getError() !== gl.NO_ERROR) throw new Error('WebGL rendering failed')
  return [...pixel]
}
