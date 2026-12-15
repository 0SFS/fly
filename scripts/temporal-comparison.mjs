import { regions } from "./temporal-oracle.mjs";

// Error limits in 8-bit code values, fixed across devices. Compare only
// corresponding times. Never register, rescale or blur the result to fit.
const limits = {
  //             MAE, p99, SSIM, opposite edge steps (%), residual strobe
  full:         [7,   48,  .78,  5,  8],
  aircraft:     [9,   70,  .80,  6, 12],
  propeller:    [10,  80,  .80,  6, 12],
  silhouette:   [8,   64,  .77,  6, 10],
  terrain:      [8,   52,  .68,  6, 10],
  blades:       [12,  90,  .76,  8, 15],
  struts:       [12,  90,  .75,  8, 15],
  compass:      [3,   24,  .95,  2,  4],
  perimeter:    [8,   52,  .70,  5, 10],
};

function bucket() {
  return { n: 0, l1: 0, sq: 0, hist: new Uint32Array(256), ssim: 0, strobe: 0, triples: 0,
    edges: 0, backward: 0, sharp: [0,0], refSharp: [0,0], phaseL1: [0,0], phaseN: [0,0] };
}

const round = v => Math.round(v * 10000) / 10000;
const luma = (a,k) => (a[k]+2*a[k+1]+a[k+2])/4;
function quantile(hist, n, q) {
  let left = Math.ceil(n*q);
  for (let i=0;i<hist.length;i++) if ((left-=hist[i])<=0) return i;
  return hist.length-1;
}
function describe(b) {
  const ss = b.sharp.map((s,i) => (s+1)/(b.refSharp[i]+1));
  return { pixels:b.n, l1:round(b.l1/b.n), p99:quantile(b.hist,b.n,0.99),
    psnr:round(10*Math.log10(65025/Math.max(1e-8,b.sq/b.n))), ssim:round(b.ssim/b.n),
    backwardPct:round(100*b.backward/Math.max(1,b.edges)), edges:b.edges,
    strobe:round(b.strobe/Math.max(1,b.triples)), sharpnessRatio:round(b.phaseN[1]?ss[1]/ss[0]:1),
    realL1:round(b.phaseL1[0]/Math.max(1,b.phaseN[0])), generatedL1:round(b.phaseL1[1]/Math.max(1,b.phaseN[1])) };
}

// Fixed 8×8 luma SSIM. Region membership is evaluated per pixel, with
// neighbouring background retained in the local contrast window.
function ssimMap(a,b,w,h) {
  const out=new Float32Array(w*h);
  for(let y=0;y<h;y+=8) for(let x=0;x<w;x+=8) {
    let n=0,s=0,t=0,ss=0,tt=0,st=0;
    const top=Math.min(y+8,h),right=Math.min(x+8,w);
    for(let j=y;j<top;j++) for(let i=x;i<right;i++) {
      const k=4*(j*w+i), u=luma(a,k),v=luma(b,k);
      n++; s+=u; t+=v; ss+=u*u; tt+=v*v; st+=u*v;
    }
    s/=n; t/=n;
    const mean=(2*s*t+6.5025)/(s*s+t*t+6.5025);
    const value=mean*(2*(st/n-s*t)+58.5225)/((ss+tt)/n-s*s-t*t+58.5225);
    for(let j=y;j<top;j++) out.fill(value,j*w+x,j*w+right);
  }
  return out;
}

export function createComparison(w,h,ratio,scenario) {
  const buckets = regions.map(bucket);
  const vectors = {};
  const failures = [];
  let last, penultimate, count=0, phaseErrors=0, frozen=0;
  return {
    vector(id,dx,dy,matched) {
      const v=vectors[id]??={ n:0, missing:0, max:0, hist:new Uint32Array(4097) };
      const px=Math.hypot(dx,dy);
      if (!Number.isFinite(px)) throw Error("Non-finite velocity");
      v.n++; v.missing+=!matched; v.max=Math.max(v.max,px);
      v.hist[Math.min(4096,Math.round(px*100))]++;
    },
    add(test,{rgba:ref,mask},tick,rendered,expectedRender) {
      if (test.length!==4*w*h || ref.length!==test.length || mask.length!==w*h || tick!==count++) throw Error("Frame mismatch");
      if (rendered!==expectedRender) phaseErrors++;
      const phase=Number(tick%ratio!==0);
      const ssim=ssimMap(test,ref,w,h);
      let worst=0, change=0, truthChange=0;
      for(let i=0;i<w*h;i++) {
        const k=i*4;
        const dr=Math.abs(test[k]-ref[k]),dg=Math.abs(test[k+1]-ref[k+1]),db=Math.abs(test[k+2]-ref[k+2]);
        const error=(dr+dg+db)/3;
        const a=luma(test,k), b=luma(ref,k);
        const sharp=i%w===0?0:Math.abs(a-luma(test,k-4));
        const target=i%w===0?0:Math.abs(b-luma(ref,k-4));
        const dv=last?a-luma(last.test,k):0;
        const du=last?b-luma(last.ref,k):0;
        change+=Math.abs(dv); truthChange+=Math.abs(du);
        // A reversal is a measured edge crossing in the opposite direction
        // to the crossing in the oracle. Subtract true acceleration before
        // measuring even/odd flicker, including on a reversing camera.
        const crossing=Math.abs(du)>=24;
        const reverse=crossing && dv*Math.sign(du)<-12;
        const flicker=penultimate?Math.abs(2*(dv-du)-(a-b)+luma(penultimate.test,k)-luma(penultimate.ref,k))/2:0;
        for(let bits=mask[i];bits;bits&=bits-1) {
          const j=31-Math.clz32(bits&-bits);
          const m=buckets[j];
          m.n++; m.l1+=error; m.sq+=(dr*dr+dg*dg+db*db)/3;
          m.hist[Math.round(error)]++;
          m.ssim+=ssim[i]; m.sharp[phase]+=sharp; m.refSharp[phase]+=target;
          m.phaseL1[phase]+=error; m.phaseN[phase]++;
          if (crossing) m.edges++;
          if (reverse) m.backward++;
          if (penultimate) { m.strobe+=flicker; m.triples++; }
        }
        if (mask[i]&108) worst+=error;
      }
      if (truthChange>w*h*.15 && change<truthChange*.04) frozen++;
      penultimate=last; last={test,ref};
      return worst;
    },
    summary(counts) {
      const stats={}, motion={};
      if (counts.real!==counts.expected || counts.prepared!==count || counts.presented!==count ||
        counts.terrainDraws!==counts.expected || phaseErrors) failures.push("cadence " + JSON.stringify({...counts,phaseErrors}));
      if (frozen) failures.push(frozen+" frozen frames during motion");
      regions.forEach((id,i) => {
        if (!buckets[i].n) { failures.push("Empty "+id+" mask"); return; }
        const m=stats[id]=describe(buckets[i]);
        const [mae,p99,ssim,reverse,strobe]=limits[id];
        const checks={l1:m.l1<=mae,p99:m.p99<=p99,ssim:m.ssim>=ssim,backwardPct:m.edges<40 || m.backwardPct<=reverse,
          strobe:m.strobe<=(scenario==="paused"?Math.min(strobe,1.6):strobe),
          sharpnessRatio:m.sharpnessRatio>=.76 && m.sharpnessRatio<=1.3};
        if (ratio>1) checks.generatedL1=m.generatedL1<=mae;
        for(const [key,pass] of Object.entries(checks)) if(!pass) failures.push(id+"."+key+"="+m[key]);
      });
      for (const id of ["aircraft","silhouette","blades","terrain"]) {
        const v=vectors[id];
        if (!v?.n) { failures.push("No "+id+" vectors"); continue; }
        const entry=motion[id]={ samples:v.n, missedPct:round(v.missing/v.n*100), p99:quantile(v.hist,v.n,.99)/100, max:round(v.max) };
        if (entry.missedPct>1 || entry.p99>.4) failures.push("motion."+id+"="+JSON.stringify(entry));
      }
      return { counts, phaseErrors, frozen, stats, motion, failures };
    }
  };
}
