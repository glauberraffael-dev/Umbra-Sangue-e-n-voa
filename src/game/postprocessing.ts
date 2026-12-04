import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';

export const PS2_INTERNAL_SCALE = 0.55;

export function computePs2Resolution(width: number, height: number): { w: number; h: number } {
  const safeH = Math.max(1, height);
  const aspect = Math.max(0.8, Math.min(2.4, width / safeH));
  const targetH = 292;
  const targetW = Math.round(targetH * aspect);
  return {
    w: Math.max(340, Math.min(600, targetW)),
    h: targetH,
  };
}

export const ShadowImmersionShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uTime: { value: 0 },
    uShadowDepth: { value: 0 },
    uCrimsonSense: { value: 0 },
    uKillCam: { value: 0 },
    uResolution: { value: new THREE.Vector2(512, 292) },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uTime;
    uniform float uShadowDepth;
    uniform float uCrimsonSense;
    uniform float uKillCam;
    uniform vec2 uResolution;
    varying vec2 vUv;

    float bayer4x4(vec2 p) {
      int x = int(mod(p.x, 4.0));
      int y = int(mod(p.y, 4.0));
      int idx = x + y * 4;
      if (idx == 0) return 0.0 / 16.0;
      if (idx == 1) return 8.0 / 16.0;
      if (idx == 2) return 2.0 / 16.0;
      if (idx == 3) return 10.0 / 16.0;
      if (idx == 4) return 12.0 / 16.0;
      if (idx == 5) return 4.0 / 16.0;
      if (idx == 6) return 14.0 / 16.0;
      if (idx == 7) return 6.0 / 16.0;
      if (idx == 8) return 3.0 / 16.0;
      if (idx == 9) return 11.0 / 16.0;
      if (idx == 10) return 1.0 / 16.0;
      if (idx == 11) return 9.0 / 16.0;
      if (idx == 12) return 15.0 / 16.0;
      if (idx == 13) return 7.0 / 16.0;
      if (idx == 14) return 13.0 / 16.0;
      return 5.0 / 16.0;
    }

    float filmHash(vec2 p) {
      p = fract(p * vec2(123.34, 456.21));
      p += dot(p, p + 45.32);
      return fract(p.x * p.y);
    }

    void main() {
      // Grade de resolução interna PS2 + leve jitter de raster/vértice em baixa fidelidade
      vec2 ps2Grid = max(vec2(320.0, 224.0), floor(uResolution));
      float frameTick = floor(uTime * 22.0);
      vec2 blockCell = floor(vUv * vec2(26.0, 18.0));
      float jitterSeed = filmHash(blockCell + vec2(frameTick * 0.41, frameTick * 0.73));
      vec2 rasterJitter = (vec2(jitterSeed, filmHash(blockCell + 9.1 + frameTick)) - 0.5)
                        * (0.28 + 0.24 * uShadowDepth) / ps2Grid;
      vec2 snappedUv = (floor((vUv + rasterJitter) * ps2Grid) + 0.5) / ps2Grid;

      vec2 centered = snappedUv - 0.5;
      float dist = length(centered);
      vec2 dir = dist > 0.0001 ? centered / dist : vec2(0.0);

      // Mantém foco central limpo e distorce levemente a periferia quando imerso nas sombras
      float edgeMask = smoothstep(0.18, 0.72, dist);
      float wave = sin(snappedUv.y * 13.0 + uTime * 2.0) * cos(snappedUv.x * 10.5 - uTime * 1.5);
      float warp = (0.011 + 0.0038 * wave) * uShadowDepth * edgeMask;

      vec2 baseUv = clamp(
        snappedUv - dir * warp + vec2(wave * 0.0022, -wave * 0.0018) * uShadowDepth * edgeMask,
        0.001,
        0.999
      );

      // Refração cromática periférica sutil em sombra profunda, Sentido Carmesim e kill-cam
      float chroma = (0.0008 + 0.0030 * uShadowDepth + 0.0020 * uCrimsonSense + 0.0042 * uKillCam) * edgeMask;
      vec2 uvR = clamp(baseUv + dir * chroma, 0.001, 0.999);
      vec2 uvB = clamp(baseUv - dir * chroma, 0.001, 0.999);

      float r = texture2D(tDiffuse, uvR).r;
      vec4 centerSample = texture2D(tDiffuse, baseUv);
      float b = texture2D(tDiffuse, uvB).b;
      vec3 color = vec3(r, centerSample.g, b);

      // Paleta nostálgica PS2 ligeiramente dessaturada (preservando tons de sangue/âmbar)
      float baseLuma = dot(color, vec3(0.299, 0.587, 0.114));
      float redAccent = clamp((color.r - max(color.g, color.b)) * 2.2, 0.0, 1.0);
      float desatFactor = mix(0.26, 0.34, uShadowDepth) * (1.0 - redAccent * 0.45);
      vec3 coldShadowDesat = vec3(baseLuma * 0.96, baseLuma * 0.99, baseLuma * 1.05);
      color = mix(color, coldShadowDesat, desatFactor);

      // Contraste noturno e leve tom índigo quando o jogador está oculto nas sombras
      float contrastBoost = 1.04 + 0.22 * uShadowDepth;
      color = max(vec3(0.0), (color - 0.13) * contrastBoost + 0.13);
      vec3 shadowTint = mix(vec3(1.0), vec3(0.90, 0.95, 1.14), uShadowDepth * 0.65);
      color *= shadowTint;

      // Ressonância carmesim e pulso cardíaco periférico na Visão de Sangue (Sentido Carmesim)
      if (uCrimsonSense > 0.01) {
        float heartPulse = pow(max(0.0, sin(uTime * 3.6)), 6.0) + pow(max(0.0, sin(uTime * 3.6 - 0.52)), 8.0) * 0.65;
        float crimsonEdge = smoothstep(0.26, 0.78, dist) * uCrimsonSense;
        color *= mix(1.0, 0.76 + 0.16 * (1.0 - crimsonEdge), uCrimsonSense * 0.55);
        color.r += crimsonEdge * (0.065 + 0.055 * heartPulse);
        color.b += crimsonEdge * 0.018;
      }

      // Leve granulação de filme contínua (24fps) para reforçar atmosfera analógica PS2
      float grainTick = floor(uTime * 24.0);
      vec2 ps2Pixel = floor(snappedUv * ps2Grid);
      float fineGrain = (filmHash(ps2Pixel * 0.85 + grainTick * 13.7) - 0.5);
      float grainAmount = mix(0.028, 0.044, uShadowDepth);
      color = clamp(color + fineGrain * grainAmount * (0.55 + 0.45 * smoothstep(0.0, 0.35, baseLuma)), 0.0, 1.0);

      // Finalização cinematográfica em câmera lenta (stealth kill)
      if (uKillCam > 0.005) {
        float luma = dot(color, vec3(0.299, 0.587, 0.114));
        float redDominance = clamp((color.r - max(color.g, color.b)) * 2.6, 0.0, 1.0);
        vec3 agedSepia = vec3(luma * 1.04, luma * 0.89, luma * 0.74);
        vec3 crimsonPop = vec3(color.r * 1.24, color.g * 0.62, color.b * 0.62);
        vec3 graded = mix(agedSepia, crimsonPop, redDominance * 0.82);
        graded = max(vec3(0.0), (graded - 0.12) * 1.26 + 0.12);

        float grain = (filmHash(floor(gl_FragCoord.xy * 0.65) + grainTick * 17.3) - 0.5) * 0.16;
        float scratchLine = step(0.994, filmHash(vec2(floor(vUv.x * 260.0), grainTick * 0.7)));
        float scratchMask = smoothstep(0.15, 0.85, filmHash(vec2(vUv.y * 4.0, grainTick)));
        float flicker = 0.95 + 0.05 * sin(uTime * 37.0);

        graded = (graded + grain - scratchLine * scratchMask * 0.12) * flicker;
        float killVignette = 1.0 - smoothstep(0.22, 0.74, dist) * 0.58;
        graded *= killVignette;

        color = mix(color, clamp(graded, 0.0, 1.0), uKillCam);
      }

      // Vinheta periférica suave + intensificação em sombras profundas
      float vignette = 1.0 - smoothstep(0.32, 0.80, dist) * (0.14 + 0.44 * uShadowDepth);
      color *= vignette;

      // Dithering ordenado 4x4 de 16-bit (PS2 GS) e scanlines discretas nas bordas
      float lum = dot(color, vec3(0.299, 0.587, 0.114));
      float shadowMask = smoothstep(0.50, 0.03, lum);
      float ditherAmt = mix(0.45, 1.32, shadowMask);
      float dither = ((bayer4x4(ps2Pixel) - 0.5) / 21.0) * ditherAmt;
      color = clamp(floor((color + dither) * 31.0 + 0.5) / 31.0, 0.0, 1.0);

      float edgeGridMask = smoothstep(0.32, 0.82, dist);
      float scan = mix(1.0, 0.968 + 0.032 * sin(ps2Pixel.y * 3.14159), edgeGridMask);
      color *= scan;

      gl_FragColor = vec4(color, centerSample.a);
    }
  `,
};

export interface ShadowComposerRig {
  composer: EffectComposer;
  bloomPass: UnrealBloomPass;
  shadowPass: ShaderPass;
}

export function createShadowComposer(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
): ShadowComposerRig {
  const composer = new EffectComposer(renderer);
  const size = new THREE.Vector2();
  renderer.getSize(size);
  composer.setPixelRatio(PS2_INTERNAL_SCALE);
  composer.setSize(size.x, size.y);

  const renderPass = new RenderPass(scene, camera);
  composer.addPass(renderPass);

  // Bloom seletivo sutil apenas para fontes emissivas HDR (lampiões, vitrines, sangue/magia)
  const bloomPass = new UnrealBloomPass(
    new THREE.Vector2(Math.max(256, size.x), Math.max(256, size.y)),
    0.40,
    0.36,
    0.92,
  );
  composer.addPass(bloomPass);

  const ps2Res = computePs2Resolution(size.x, size.y);
  const shadowPass = new ShaderPass(ShadowImmersionShader);
  shadowPass.uniforms.uResolution.value.set(ps2Res.w, ps2Res.h);
  composer.addPass(shadowPass);

  const outputPass = new OutputPass();
  composer.addPass(outputPass);

  return { composer, bloomPass, shadowPass };
}
