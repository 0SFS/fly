// Independent, perspective-correct CPU coverage and correspondence oracle.
// The tested shaders never see the oracle's classifications or matrices.
import { Matrix } from "@babylonjs/core/Maths/math.vector.js";

const BODY = 1, BLADE = 2, DISC = 3, STRUT = 4, GLASS = 5;
export const regions = ["full", "aircraft", "propeller", "silhouette", "terrain", "blades", "struts", "compass", "perimeter"];
const geometry = new WeakMap();

function transform(m, x, y, z, w = 1) {
  return [x*m[0]+y*m[4]+z*m[8]+w*m[12], x*m[1]+y*m[5]+z*m[9]+w*m[13],
    x*m[2]+y*m[6]+z*m[10]+w*m[14], x*m[3]+y*m[7]+z*m[11]+w*m[15]];
}

export function capturePose(flight, pose, crop) {
  const view = flight.camera.getViewMatrix(true).multiply(flight.camera.getProjectionMatrix());
  // Velocity is sampled on the untrimmed world target, while the image
  // oracle always uses the original display frustum.
  if (crop) {
    const window = Matrix.Scaling(crop.scaleX, crop.scaleY, 1);
    window.setTranslationFromFloats(crop.offsetX, crop.offsetY, 0);
    view.multiplyToRef(window, view);
  }
  const parts = flight.meshes.map(mesh => {
    if (!geometry.has(mesh)) {
      const type = mesh.name === "Propeller" ? BLADE : mesh.name === "propeller-disc" ? DISC :
        mesh.name.startsWith("Strut") ? STRUT : mesh.material.needAlphaBlending() ? GLASS : BODY;
      geometry.set(mesh, { type, positions: mesh.getVerticesData("position"), indices: mesh.getIndices() });
    }
    return { ...geometry.get(mesh), clip: mesh.computeWorldMatrix(true).multiply(view).m };
  });
  const { x, y } = pose.mark;
  return { parts, view: view.m, inverse: Matrix.Invert(view).m, offset: pose.offset, mark: [x, y] };
}

function raster(state, w, h, previous, jx = 0, jy = 0) {
  const type = new Uint8Array(w*h);
  const distance = new Float32Array(w*h).fill(Infinity);
  const velocity = previous && new Float32Array(w*h*2);
  const prop = [w, h, 0, 0];
  for (let p = 0; p < state.parts.length; p++) {
    const part = state.parts[p], { positions, indices, clip } = part;
    if (part.type === GLASS) continue;
    const vertices = [];
    for (let i=0; i<positions.length; i+=3) {
      const x = positions[i], y = positions[i+1], z = positions[i+2];
      const v = transform(clip,x,y,z);
      const X = (v[0]/v[3]+1)*0.5*w + jx - 0.5, Y = (1-v[1]/v[3])*0.5*h - jy - 0.5;
      const old = previous && transform(previous.parts[p].clip,x,y,z);
      vertices.push({ x: X, y: Y, iw: 1/v[3], old });
      if (part.type === DISC && v[3] > 0) {
        prop[0] = Math.min(prop[0],X); prop[1] = Math.min(prop[1],Y);
        prop[2] = Math.max(prop[2],X); prop[3] = Math.max(prop[3],Y);
      }
    }
    if (part.type === DISC) continue;
    for (let i=0; i<indices.length; i+=3) {
      const a=vertices[indices[i]], b=vertices[indices[i+1]], c=vertices[indices[i+2]];
      if (Math.min(a.iw,b.iw,c.iw) <= 0) continue;
      const bx=b.x-a.x, by=b.y-a.y, cx=c.x-a.x, cy=c.y-a.y;
      const det=bx*cy-by*cx;
      if (Math.abs(det)<1e-7) continue;
      const x0=Math.max(0,Math.ceil(Math.min(a.x,b.x,c.x))), x1=Math.min(w-1,Math.max(a.x,b.x,c.x));
      const y0=Math.max(0,Math.ceil(Math.min(a.y,b.y,c.y))), y1=Math.min(h-1,Math.max(a.y,b.y,c.y));
      for (let y=y0;y<=y1;y++) for (let x=x0;x<=x1;x++) {
        const u=((x-a.x)*cy-(y-a.y)*cx)/det, v=(bx*(y-a.y)-by*(x-a.x))/det;
        if (u<0 || v<0 || u+v>1) continue;
        const A=(1-u-v)*a.iw, B=u*b.iw, C=v*c.iw, z=1/(A+B+C);
        const k=y*w+x;
        if (z>=distance[k]) continue;
        type[k]=part.type; distance[k]=z;
        if (!previous) continue;
        const pw=A*a.old[3]+B*b.old[3]+C*c.old[3];
        velocity[k*2]=((A*a.old[0]+B*b.old[0]+C*c.old[0])/pw+1)*w/2-(x+0.5-jx);
        velocity[k*2+1]=((A*a.old[1]+B*b.old[1]+C*c.old[1])/pw+1)*h/2-(h-y-0.5-jy);
      }
    }
  }
  return { type, velocity, distance, prop };
}

// Two-pass chamfer distance from the projected silhouette, in output pixels.
function edges(type,w,h) {
  const d = new Float32Array(type.length).fill(1e4);
  for (let i=w;i<d.length;i++) {
    if (!!type[i] !== !!type[i-w]) d[i]=d[i-w]=0;
    if (i%w && !!type[i] !== !!type[i-1]) d[i]=d[i-1]=0;
  }
  for (const s of [1,-1]) for (let k=0;k<d.length;k++) {
    const i=s===1?k:d.length-1-k, j=i-s*w;
    if (i%w===(s===1?0:w-1) || j<0 || j>=d.length) continue;
    d[i]=Math.min(d[i],d[i-s]+1,d[j]+1,d[j-s]+1.414,d[j+s]+1.414);
  }
  return d;
}

function groundPoint(state, u, v, groundY) {
  // Intersect the current camera ray with the independent world plane.
  const a = transform(state.inverse,u*2-1,v*2-1,1);
  const b = transform(state.inverse,u*2-1,v*2-1,0.5);
  const f = (groundY-a[1]/a[3])/(b[1]/b[3]-a[1]/a[3]);
  if (!(f>0)) return null;
  const x=a[0]/a[3]+f*(b[0]/b[3]-a[0]/a[3]);
  const z=a[2]/a[3]+f*(b[2]/b[3]-a[2]/a[3]);
  return Math.max(Math.abs(x),Math.abs(z-state.offset))<35000 ? [x,groundY,z] : null;
}

export function aircraftMask(state,w,h,groundY) {
  const { type, prop } = raster(state,w,h);
  const edge = edges(type,w,h);
  const mask = new Uint16Array(w*h);
  const factor = h/(2*Math.tan(0.93/2));
  const mx=w/2+state.mark[0]*factor, my=h/2-state.mark[1]*factor;
  for (let y=0;y<h;y++) for(let x=0;x<w;x++) {
    const k=y*w+x;
    let flags=1;
    if (type[k] && edge[k]>=1) flags|=2;
    if (x>=prop[0]-2 && y>=prop[1]-2 && x<=prop[2]+2 && y<=prop[3]+2) flags|=4;
    if (edge[k]<=16) flags|=8;
    if (type[k]===BLADE) flags|=32;
    if (type[k]===STRUT) flags|=64;
    if (Math.abs(x-mx)<=12 && Math.abs(y-my)<=10) flags|=128;
    if (flags===1 && groundPoint(state,(x+.5)/w,1-(y+.5)/h,groundY)) flags|=16;
    // Fast pans reveal previously offscreen terrain. Inspect this strip on
    // its own so a stretched column cannot hide in an acceptable average.
    if (x < w*.04 || x >= w*.96 || y < h*.04 || y >= h*.96) flags|=256;
    mask[k]=flags;
  }
  return mask;
}

export async function checkVelocity(engine,data,state,previous,groundY,comparison) {
  const { renderWidth:w,renderHeight:h,jitterPxX:jx,jitterPxY:jy,dynamicVelocityTexture:texture }=data;
  if (!texture || texture.width!==w || texture.height!==h) throw Error("Missing or incorrectly sized dynamic velocity target");
  const raw=await engine._readTexturePixels(texture,w,h);
  const { type,velocity }=raster(state,w,h,previous,jx,jy);
  const edge=edges(type,w,h);
  for(let k=0;k<w*h;k++) {
    const x=k%w,y=Math.floor(k/w);
    // Both Babylon render targets use a lower-left UV origin.
    const n=((h-1-y)*w+x)*4;
    if (type[k]) {
      const id=type[k]===BLADE?"blades":edge[k]<1?"silhouette":"aircraft";
      comparison.vector(id,raw[n]*w-velocity[2*k],raw[n+1]*h-velocity[2*k+1],raw[n+2]>0);
    } else if (edge[k]>3 && x%11===4 && y%13===5) {
      const u=(x+.5-jx)/w,v=1-(y+.5+jy)/h;
      const point=groundPoint(state,u,v,groundY);
      if (!point) continue;
      const cur=transform(state.view,...point);
      point[2]+=previous.offset-state.offset;
      const prev=transform(previous.view,...point);
      const test=transform(data.reprojMatrix.m,2*u-1,2*v-1,cur[2]/cur[3]);
      if (prev[3]>0.1 && Math.abs(prev[0])<prev[3] && Math.abs(prev[1])<prev[3]) {
        comparison.vector("terrain",(test[0]/test[3]-prev[0]/prev[3])*w/2,(test[1]/test[3]-prev[1]/prev[3])*h/2,raw[n+2]===0);
      }
    }
  }
}
