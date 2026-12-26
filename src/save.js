// Copy the last resolved image instead of requesting a new stochastic sample.
export async function readFrame(renderer) {
  const { device, history, format } = renderer;
  const { texture } = history;
  const { width, height } = texture;
  const bytesPerRow = Math.ceil(width / 64) * 256;
  const data = device.createBuffer({
    size: bytesPerRow * height,
    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  });
  try {
    const cmd = device.createCommandEncoder();
    cmd.copyTextureToBuffer({ texture }, { buffer: data, bytesPerRow }, [width, height]);
    device.queue.submit([cmd.finish()]);
    await data.mapAsync(GPUMapMode.READ);
    const raw = new Uint8Array(data.getMappedRange());
    const img = new ImageData(width, height);
    for (let y = 0; y < height; y++)
      img.data.set(raw.subarray(y * bytesPerRow, y * bytesPerRow + 4 * width), y * width * 4);
    if (format === 'bgra8unorm')
      for (let i = 0; i < img.data.length; i += 4) {
        const r = img.data[i];
        img.data[i] = img.data[i + 2];
        img.data[i + 2] = r;
      }
    return img;
  } finally {
    data.destroy();
  }
}

export async function saveFrame(renderer, name) {
  const img = await readFrame(renderer);
  const { width, height } = img;
  const surface = document.createElement('canvas');
  surface.width = width;
  surface.height = height;
  surface.getContext('2d').putImageData(img, 0, 0);
  const blob = await new Promise((resolve) => surface.toBlob(resolve));
  download(blob, name + '.png');
}

export function download(blob, name) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
}
