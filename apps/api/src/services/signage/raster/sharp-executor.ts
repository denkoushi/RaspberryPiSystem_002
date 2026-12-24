import sharp from 'sharp';

export type SharpJob = (
  | { svg: string; density?: number }
  | { path: string }
  | { buffer: Buffer }
) & {
  resize?: { width: number; height: number; fit?: 'fill' | 'contain' | 'cover'; background?: string };
  composite?: Array<{ input: Buffer; left: number; top: number }>;
} & ({ format: 'png' } | { format: 'jpeg'; quality?: number; mozjpeg?: true });

export async function executeSharp(job: SharpJob): Promise<Buffer> {
  const input = 'svg' in job ? Buffer.from(job.svg) : 'path' in job ? job.path : job.buffer;
  const image = 'density' in job ? sharp(input, { density: job.density }) : sharp(input);
  if (job.resize) {
    const { width, height, ...options } = job.resize;
    image.resize(width, height, options);
  }
  if (job.composite) image.composite(job.composite);
  if (job.format === 'png') return image.png().toBuffer();
  const { quality, mozjpeg } = job;
  return image.jpeg({ ...(quality !== undefined && { quality }), ...(mozjpeg && { mozjpeg }) }).toBuffer();
}
