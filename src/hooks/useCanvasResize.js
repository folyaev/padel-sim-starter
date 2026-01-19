// src/hooks/useCanvasResize.js
import { useEffect } from "react";

/** Auto-resize a canvas element to fit parent (max 900px wide, 1:2 aspect). */
export function useCanvasResize(canvasRef){
  useEffect(()=>{
    const resize=()=>{
      const p=canvasRef.current?.parentElement; if(!p) return;
      const w=Math.min(p.clientWidth,900);
      const h=Math.min(p.clientHeight||w*2, w*2);
      const dpr=window.devicePixelRatio||1;
      const c=canvasRef.current; if(!c) return;
      c.style.width=`${w}px`; c.style.height=`${h}px`;
      c.width=Math.floor(w*dpr); c.height=Math.floor(h*dpr);
    };
    resize();
    window.addEventListener('resize', resize);
    return ()=>window.removeEventListener('resize', resize);
  },[canvasRef]);
}