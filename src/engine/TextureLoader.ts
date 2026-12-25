import * as THREE from 'three';

export interface PBRTextureSet {
  albedo: THREE.Texture;
  normal: THREE.Texture;
  roughness: THREE.Texture;
}

export interface LoadedTextures {
  sandDry: PBRTextureSet;
  sandWet: PBRTextureSet;
  rockGranite: PBRTextureSet;
  driftwood: PBRTextureSet;
  shellNacre: PBRTextureSet;
  softCircle: THREE.Texture;
  sparkle: THREE.Texture;
}

function createSoftCircleTexture(): THREE.Texture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(64, 64, 4, 64, 64, 62);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.45, 'rgba(255,255,255,0.75)');
  grad.addColorStop(0.8, 'rgba(255,255,255,0.18)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createSparkleTexture(): THREE.Texture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 128, 128);
  const grad = ctx.createRadialGradient(64, 64, 0, 64, 64, 58);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.2, 'rgba(255,248,210,0.85)');
  grad.addColorStop(0.5, 'rgba(255,230,150,0.18)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);

  // Crisp 4-point star flare
  ctx.fillStyle = 'rgba(255,255,255,0.95)';
  ctx.beginPath();
  ctx.moveTo(64, 8);
  ctx.quadraticCurveTo(68, 60, 120, 64);
  ctx.quadraticCurveTo(68, 68, 64, 120);
  ctx.quadraticCurveTo(60, 68, 8, 64);
  ctx.quadraticCurveTo(60, 60, 64, 8);
  ctx.closePath();
  ctx.fill();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export async function loadAllTextures(renderer: THREE.WebGLRenderer): Promise<LoadedTextures> {
  const loader = new THREE.TextureLoader();
  const maxAniso = Math.min(16, renderer.capabilities.getMaxAnisotropy());

  const loadTex = (url: string, isSRGB: boolean): Promise<THREE.Texture> =>
    new Promise((resolve, reject) => {
      loader.load(
        url,
        (tex) => {
          tex.wrapS = THREE.RepeatWrapping;
          tex.wrapT = THREE.RepeatWrapping;
          tex.anisotropy = maxAniso;
          tex.colorSpace = isSRGB ? THREE.SRGBColorSpace : THREE.NoColorSpace;
          tex.needsUpdate = true;
          resolve(tex);
        },
        undefined,
        reject
      );
    });

  const loadSet = async (baseName: string): Promise<PBRTextureSet> => {
    const [albedo, normal, roughness] = await Promise.all([
      loadTex(`./textures/${baseName}_albedo.webp`, true),
      loadTex(`./textures/${baseName}_normal.webp`, false),
      loadTex(`./textures/${baseName}_roughness.webp`, false),
    ]);
    return { albedo, normal, roughness };
  };

  const [sandDry, sandWet, rockGranite, driftwood, shellNacre] = await Promise.all([
    loadSet('sand_dry'),
    loadSet('sand_wet'),
    loadSet('rock_granite'),
    loadSet('driftwood'),
    loadSet('shell_nacre'),
  ]);

  return {
    sandDry,
    sandWet,
    rockGranite,
    driftwood,
    shellNacre,
    softCircle: createSoftCircleTexture(),
    sparkle: createSparkleTexture(),
  };
}
