/**
 * Applies a 3D LUT to a picture on the GPU (WebGL2, trilinear like export's lut3d=interp=trilinear).
 * One shared canvas: the result must be drawn straight away (before the next apply).
 */
import type { Lut } from './luts';

const VS = `#version 300 es
in vec2 p;
out vec2 uv;
void main() { uv = vec2(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5); gl_Position = vec4(p, 0.0, 1.0); }`;
const FS = `#version 300 es
precision highp float;
precision highp sampler3D;
uniform sampler2D img;
uniform sampler3D lut;
uniform float n;
uniform float mixv;
in vec2 uv;
out vec4 o;
void main() {
  vec4 c = texture(img, uv);
  vec3 q = clamp(c.rgb, 0.0, 1.0) * ((n - 1.0) / n) + 0.5 / n;
  vec3 g = texture(lut, q).rgb;
  o = vec4(mix(c.rgb, g, mixv), c.a);
}`;

class LutGL {
  canvas = document.createElement('canvas');
  private gl: WebGL2RenderingContext | null = null;
  private prog: WebGLProgram | null = null;
  private img: WebGLTexture | null = null;
  private luts = new WeakMap<Lut, WebGLTexture>();
  private failed = false;

  private init(): WebGL2RenderingContext | null {
    if (this.gl || this.failed) return this.gl;
    const gl = this.canvas.getContext('webgl2', { premultipliedAlpha: false, preserveDrawingBuffer: true, antialias: false });
    if (!gl) {
      this.failed = true;
      return null;
    }
    const sh = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader');
      return s;
    };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS));
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog);
    gl.useProgram(prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'p');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    gl.uniform1i(gl.getUniformLocation(prog, 'img'), 0);
    gl.uniform1i(gl.getUniformLocation(prog, 'lut'), 1);
    this.img = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.img);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]])
      gl.texParameteri(gl.TEXTURE_2D, k, v);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    this.gl = gl;
    this.prog = prog;
    return gl;
  }

  private lutTex(gl: WebGL2RenderingContext, l: Lut) {
    let t = this.luts.get(l);
    if (t) return t;
    t = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_3D, t);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB16F, l.size, l.size, l.size, 0, gl.RGB, gl.FLOAT, l.data);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE]])
      gl.texParameteri(gl.TEXTURE_3D, k, v);
    this.luts.set(l, t);
    return t;
  }

  /** The picture through the LUT at w×h, or null if WebGL isn't available (then draw the original). */
  apply(src: TexImageSource, w: number, h: number, l: Lut, mix = 1): HTMLCanvasElement | null {
    let gl: WebGL2RenderingContext | null;
    try {
      gl = this.init();
    } catch (e) {
      console.warn('LUT preview unavailable', e);
      this.failed = true;
      return null;
    }
    if (!gl || !this.prog) return null;
    w = Math.max(1, Math.min(4096, Math.round(w)));
    h = Math.max(1, Math.min(4096, Math.round(h)));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    gl.viewport(0, 0, w, h);
    const tex = this.lutTex(gl, l);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_3D, tex);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.img);
    try {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
    } catch {
      return null;
    }
    gl.uniform1f(gl.getUniformLocation(this.prog, 'n'), l.size);
    gl.uniform1f(gl.getUniformLocation(this.prog, 'mixv'), Math.max(0, Math.min(1, mix)));
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    return this.canvas;
  }
}

export const lutGL = new LutGL();
