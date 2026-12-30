/// <reference types="@webgpu/types" />
import type { Box, Frame } from './tracker'
const shader = `
struct Params { w:u32,h:u32,x:u32,y:u32,bw:u32,bh:u32,stride:u32,wide:u32 }
@group(0) @binding(0) var<uniform> p:Params;
@group(0) @binding(1) var<storage,read> a:array<u32>;
@group(0) @binding(2) var<storage,read> b:array<u32>;
@group(0) @binding(3) var<storage,read_write> scores:array<u32>;
@group(0) @binding(4) var<storage,read_write> winner:atomic<u32>;
@group(0) @binding(5) var<storage,read> probes:array<u32>;

fn delta(i:u32,j:u32)->u32{
 let x=(a[i/4u]>>((i%4u)*8u))&255u;
 let y=(b[j/4u]>>((j%4u)*8u))&255u;
 return max(x,y)-min(x,y);
}
fn cost(src:u32,dst:u32,back:bool)->u32{
 var sum=0u;
 for(var y=0u;y<p.bh;y+=p.stride){
   for(var x=0u;x<p.bw;x+=p.stride){
     let off=x+y*p.w;
     sum+=delta(select(src,dst,back)+off,select(dst,src,back)+off);
   }
 }
 return sum;
}
fn position(base:vec2u,i:u32)->vec2u{
 return base+vec2u(i%25u,i/25u)-vec2u(12u);
}
fn local(i:u32,back:bool){
 if(i>=625u){return;}
 let origin=vec2u(p.x,p.y);
 var src=origin;
 if(back){src=position(origin,atomicLoad(&winner)%1024u);}
 let dst=position(src,i);
 let slot=select(i,i+625u,back);
 scores[slot]=0xffffffffu;
 if(any(dst>vec2u(p.w-p.bw,p.h-p.bh))){return;}
 let value=cost(src.x+src.y*p.w,dst.x+dst.y*p.w,back);
 scores[slot]=value;
 if(!back){atomicMin(&winner,value*1024u+i);}
}
@compute @workgroup_size(64)
fn forward(@builtin(global_invocation_id) id:vec3u){local(id.x,false);}
@compute @workgroup_size(64)
fn reverseSearch(@builtin(global_invocation_id) id:vec3u){local(id.x,true);}
@compute @workgroup_size(64)
fn broad(@builtin(global_invocation_id) id:vec3u){
 let i=id.x;
 if(i>=p.wide*(p.h-p.bh+1u)){return;}
 let src=p.x+p.y*p.w;
 let dst=i%p.wide+(i/p.wide)*p.w;
 var sum=0u;
 for(var k=0u;k<12u;k++){
   let off=probes[k];
   sum+=delta(src+off,dst+off);
 }
 scores[i]=0xffffffffu;
 if(sum<=264u){var total=0u;
 for(var y=0u;y<p.bh;y+=(p.bh+19u)/20u){
   for(var x=0u;x<p.bw;x+=(p.bw+19u)/20u){
     let off=x+y*p.w;
     total+=delta(src+off,dst+off);
   }
 }
 scores[i]=total;}
}
`

export async function createGpu() {
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' })
  if (!adapter || adapter.info.isFallbackAdapter) throw Error('Hardware GPU unavailable')
  const device = await adapter.requestDevice()
  let failed = false
  void device.lost.then(() => (failed = true))
  device.onuncapturederror = () => (failed = true)
  const module = device.createShaderModule({ code: shader })
  const layout = device.createBindGroupLayout({
    entries: (
      [
        'uniform',
        'read-only-storage',
        'read-only-storage',
        'storage',
        'storage',
        'read-only-storage',
      ] as const
    ).map((type, binding) => ({ binding, visibility: GPUShaderStage.COMPUTE, buffer: { type } })),
  })
  const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] })
  const pipelines = await Promise.all(
    ['forward', 'reverseSearch', 'broad'].map((entryPoint) =>
      device.createComputePipelineAsync({ layout: pipelineLayout, compute: { module, entryPoint } }),
    ),
  )
  const U = GPUBufferUsage
  const capacity = 640 * 640
  const buffer = (size: number, usage = U.STORAGE | U.COPY_DST) => device.createBuffer({ size, usage })
  const params = buffer(32, U.UNIFORM | U.COPY_DST),
    a = buffer(capacity),
    b = buffer(capacity)
  const scores = buffer(capacity * 4, U.STORAGE | U.COPY_SRC),
    winner = buffer(4),
    probes = buffer(48)
  const read = buffer(capacity * 4, U.COPY_DST | U.MAP_READ)
  const group = device.createBindGroup({
    layout,
    entries: [params, a, b, scores, winner, probes].map((buffer, binding) => ({
      binding,
      resource: { buffer },
    })),
  })
  const queue = device.queue
  const upload = (target: GPUBuffer, data: Uint8Array) => {
    const aligned = new Uint8Array((data.length + 3) & ~3)
    aligned.set(data)
    queue.writeBuffer(target, 0, aligned)
  }
  async function match(first: Frame, current: Frame, box: Box, offsets?: number[]) {
    if (failed) throw Error('GPU unavailable')
    const { width: w, height: h } = first
    const { width: bw, height: bh, x, y } = box
    const wide = w - bw + 1
    const stride = Math.ceil(Math.max(bw, bh) / 24)
    const count = offsets ? wide * (h - bh + 1) : 1250
    if (w * h > capacity || w !== current.width || h !== current.height)
      throw Error('Invalid GPU dimensions')
    queue.writeBuffer(params, 0, new Uint32Array([w, h, x, y, bw, bh, stride, wide]))
    upload(a, first.pixels)
    upload(b, current.pixels)
    queue.writeBuffer(winner, 0, new Uint32Array([0xffffffff]))
    if (offsets) queue.writeBuffer(probes, 0, new Uint32Array(offsets))
    const cmd = device.createCommandEncoder()
    for (const n of offsets ? [2] : [0, 1]) {
      const pass = cmd.beginComputePass()
      pass.setPipeline(pipelines[n]!)
      pass.setBindGroup(0, group)
      pass.dispatchWorkgroups(n === 2 ? Math.ceil(count / 64) : 10)
      pass.end()
    }
    cmd.copyBufferToBuffer(scores, 0, read, 0, count * 4)
    queue.submit([cmd.finish()])
    await read.mapAsync(GPUMapMode.READ, 0, count * 4)
    try {
      if (failed) throw Error('GPU execution interrupted')
      return new Uint32Array(read.getMappedRange(0, count * 4).slice(0))
    } finally {
      read.unmap()
    }
  }
  async function follow(first: Frame, current: Frame, box: Box) {
    const costs = await match(first, current, box)
    const stride = Math.ceil(Math.max(box.width, box.height) / 24)
    const samples = Math.ceil(box.width / stride) * Math.ceil(box.height / stride)
    const gap = Math.min(3, Math.floor(Math.min(box.width, box.height) / 6))
    function best(start: number) {
      let i = 0,
        second = 0xffffffff
      for (let j = 1; j < 625; j++) if (costs[start + j]! < costs[start + i]!) i = j
      for (let j = 0; j < 625; j++) {
        if (
          Math.max(Math.abs((j % 25) - (i % 25)), Math.abs(Math.floor(j / 25) - Math.floor(i / 25))) >
          gap
        )
          second = Math.min(second, costs[start + j]!)
      }
      const score = costs[start + i]!
      return score <= 20 * samples && second !== 0xffffffff && second - score >= 2 * samples ? i : -1
    }
    const i = best(0)
    if (i < 0) return null
    const j = best(625)
    return j === 624 - i
      ? { ...box, x: box.x + (i % 25) - 12, y: box.y + Math.floor(i / 25) - 12 }
      : null
  }
  return {
    dispose: () => device.destroy(),
    follow,
    match,
    name: [adapter.info.vendor, adapter.info.architecture].join(' ').trim() || 'WebGPU',
  }
}
export type Gpu = Awaited<ReturnType<typeof createGpu>>
