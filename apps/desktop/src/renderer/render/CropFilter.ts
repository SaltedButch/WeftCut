import { defaultFilterVert, Filter, GlProgram, GpuProgram, Matrix, Texture, UniformGroup, type Sprite } from 'pixi.js';
import { emojiCanvas } from '../motionMask/emoji';
import type { CropRect } from '../../shared/crop';
import { pinUniformBuffer, releaseUniformBuffer } from './effects/filters/uniformBufferResidency';

// Last filter, independent of the effects bypass. Mapping through the sprite
// matrix preserves source coordinates across proxy size, pivot, flips, Groups,
// filter padding and transition render targets. No video readback or mask RT.
const fragment = `
in vec2 vTextureCoord;
out vec4 finalColor;
uniform sampler2D uTexture;
uniform mat3 uCropMatrix;
uniform vec4 uCrop;
uniform vec4 uFill;
uniform vec2 uIconScale;
uniform sampler2D uIcon;
uniform vec4 uInputPixel;
void main() {
  vec2 p = (uCropMatrix * vec3(vTextureCoord, 1.0)).xy;
  vec2 aa = max(abs(uCropMatrix[0].xy) * uInputPixel.z + abs(uCropMatrix[1].xy) * uInputPixel.w, vec2(0.0000001));
  vec2 coverage = clamp(min(p - uCrop.xy, uCrop.zw - p) / aa + 0.5, 0.0, 1.0);
  vec4 original = texture(uTexture, vTextureCoord);
  vec3 color = uFill.rgb;
  if (uIconScale.x > 0.0) {
    vec2 iconUV = (p - (uCrop.xy + uCrop.zw) * 0.5) * uIconScale + 0.5;
    vec4 icon = texture(uIcon, clamp(iconUV, 0.0, 1.0));
    color = icon.rgb + color * (1.0 - icon.a);
  }
  finalColor = uFill.a < 0.0 ? original * coverage.x * coverage.y :
    mix(original, vec4(color, 1.0)*original.a, step(0.5,uFill.a)*step(0.001,coverage.x*coverage.y));
}`;
const source = `
struct GlobalFilterUniforms {
  uInputSize: vec4<f32>, uInputPixel: vec4<f32>, uInputClamp: vec4<f32>,
  uOutputFrame: vec4<f32>, uGlobalFrame: vec4<f32>, uOutputTexture: vec4<f32>,
};
struct CropUniforms { uCropMatrix: mat3x3<f32>, uCrop: vec4<f32>, uFill: vec4<f32>, uIconScale: vec2<f32> };
@group(0) @binding(0) var<uniform> gfu: GlobalFilterUniforms;
@group(0) @binding(1) var uTexture: texture_2d<f32>;
@group(0) @binding(2) var uSampler: sampler;
@group(1) @binding(0) var<uniform> cropUniforms: CropUniforms;
@group(1) @binding(1) var uIcon: texture_2d<f32>;
struct VSOutput { @builtin(position) position: vec4<f32>, @location(0) uv: vec2<f32> };
@vertex fn mainVertex(@location(0) aPosition: vec2<f32>) -> VSOutput {
  var p = aPosition * gfu.uOutputFrame.zw + gfu.uOutputFrame.xy;
  p.x = p.x * (2.0 / gfu.uOutputTexture.x) - 1.0;
  p.y = p.y * (2.0 * gfu.uOutputTexture.z / gfu.uOutputTexture.y) - gfu.uOutputTexture.z;
  return VSOutput(vec4(p, 0.0, 1.0), aPosition * (gfu.uOutputFrame.zw * gfu.uInputSize.zw));
}
@fragment fn mainFragment(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
  let p = (cropUniforms.uCropMatrix * vec3(uv, 1.0)).xy;
  let aa = max(abs(cropUniforms.uCropMatrix[0].xy) * gfu.uInputPixel.z + abs(cropUniforms.uCropMatrix[1].xy) * gfu.uInputPixel.w, vec2<f32>(0.0000001));
  let coverage = clamp(min(p - cropUniforms.uCrop.xy, cropUniforms.uCrop.zw - p) / aa + 0.5, vec2<f32>(0.0), vec2<f32>(1.0));
  let original = textureSample(uTexture, uSampler, uv);
  let fill = cropUniforms.uFill;
  if (fill.a < 0.0) { return original * coverage.x * coverage.y; }
  var color = fill.rgb;
  if (cropUniforms.uIconScale.x > 0.0) {
    let center = (cropUniforms.uCrop.xy + cropUniforms.uCrop.zw) * 0.5;
    let iconUV = (p - center) * cropUniforms.uIconScale + vec2<f32>(0.5);
    let icon = textureSampleLevel(uIcon, uSampler, clamp(iconUV, vec2<f32>(0.0), vec2<f32>(1.0)), 0.0);
    color = icon.rgb + color * (1.0 - icon.a);
  }
  return mix(original, vec4<f32>(color,1.0)*original.a, step(0.5,fill.a)*step(0.001,coverage.x*coverage.y));
}`;

export class CropFilter extends Filter {
  protected readonly cropUniforms: UniformGroup<{
    uCropMatrix: { value: Matrix; type: 'mat3x3<f32>' };
    uCrop: { value: Float32Array; type: 'vec4<f32>' };
    uFill: { value: Float32Array; type: 'vec4<f32>' };
    uIconScale: { value: Float32Array; type: 'vec2<f32>' };
  }>;
  constructor(private sprite?: Sprite) {
    // Pixi packs fields in insertion order. Match the WGSL struct exactly or
    // WebGPU reads the wrong rectangle and can leave the subject visible.
    const cropUniforms = new UniformGroup({
      uCropMatrix: { value: new Matrix(), type: 'mat3x3<f32>' },
      uCrop: { value: new Float32Array([0, 0, 1, 1]), type: 'vec4<f32>' },
      uFill: {value: new Float32Array([0,0,0,-1]), type:'vec4<f32>'},
      uIconScale: { value: new Float32Array(2), type: 'vec2<f32>' },
    });
    super({
      glProgram: GlProgram.from({ vertex: defaultFilterVert, fragment, name: 'crop-filter' }),
      gpuProgram: GpuProgram.from({ vertex: { source, entryPoint: 'mainVertex' }, fragment: { source, entryPoint: 'mainFragment' } }),
      resources: { cropUniforms, uIcon: Texture.WHITE.source },
    });
    this.cropUniforms = cropUniforms;
  }
  sync(sprite: Sprite, crop: CropRect): this {
    this.sprite = sprite;
    this.cropUniforms.uniforms.uCrop.set([crop.x, crop.y, crop.x + crop.w, crop.y + crop.h]);
    return this;
  }
  override apply(...args: Parameters<Filter['apply']>): void {
    if (!this.sprite) throw new Error("Missing mask sprite");
    args[0].calculateSpriteMatrix(this.cropUniforms.uniforms.uCropMatrix, this.sprite);
    super.apply(...args);
    pinUniformBuffer(this.cropUniforms);
  }
  override destroy(destroyPrograms = false): void {
    releaseUniformBuffer(this.cropUniforms);
    super.destroy(destroyPrograms);
  }
}

export class MotionMaskFilter extends CropFilter {
  private icon: Texture | null = null;
  private iconId = 0;
  readonly values: Record<string,number> = {};
  bindSource(sprite: Sprite) {
    const id = Math.round(this.values.emoji ?? 0);
    if (id !== this.iconId) {
      const previous = this.icon;
      const glyph = emojiCanvas(id);
      this.icon = glyph ? Texture.from(glyph, true) : null;
      this.resources.uIcon = (this.icon ?? Texture.WHITE).source;
      this.iconId = id;
      previous?.destroy(true);
    }
    const {x=0,y=0,width=0,height=0,red=0,green=0,blue=0,visible=1} = this.values;
    this.sync(sprite,{x,y,w:width,h:height});
    this.cropUniforms.uniforms.uFill.set([red,green,blue,visible]);
    const scale = this.cropUniforms.uniforms.uIconScale;
    const size = sprite.texture.orig;
    const side = Math.min(width * size.width, height * size.height);
    if (this.icon && side > 0) scale.set([size.width / side, size.height / side]);
    else scale.fill(0);
  }
  override destroy(destroyPrograms = false): void {
    super.destroy(destroyPrograms);
    this.icon?.destroy(true);
    this.icon = null;
  }
}
