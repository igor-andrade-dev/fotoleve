import { Image } from 'react-native';
import * as ImageManipulator from 'expo-image-manipulator';
import * as FileSystem from 'expo-file-system/legacy';

export type CompressionResult = {
  uri: string;
  sizeBytes: number;
  sizeKB: number;
  width: number;
  height: number;
  targetReached: boolean;
};

function getImageDimensions(
  uri: string
): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    Image.getSize(
      uri,
      (width, height) => resolve({ width, height }),
      (error) => reject(error)
    );
  });
}

async function deleteTempFile(uri?: string): Promise<void> {
  if (!uri) return;

  try {
    await FileSystem.deleteAsync(uri, { idempotent: true });
  } catch {
    // Falha ao apagar um arquivo temporário não interrompe a compressão.
  }
}

export async function compressImageTo100KB(
  originalUri: string,
  maxKB = 100
): Promise<CompressionResult> {
  if (!originalUri) {
    throw new Error('Nenhuma imagem foi informada.');
  }

  if (!Number.isFinite(maxKB) || maxKB <= 0) {
    throw new Error('O tamanho máximo deve ser maior que zero.');
  }

  const maxBytes = maxKB * 1024;
  const dimensions = await getImageDimensions(originalUri);

  const widths = [
    dimensions.width,
    1600,
    1280,
    1024,
    900,
    800,
    640,
    480,
    360,
    240,
    160,
    120,
  ]
    .filter((width) => width > 0 && width <= dimensions.width)
    .filter((width, index, list) => list.indexOf(width) === index)
    .sort((a, b) => b - a);

  const qualities = [0.8, 0.65, 0.5, 0.4, 0.3];

  let best: CompressionResult | null = null;

  try {
    for (const width of widths) {
      const height = Math.max(
        1,
        Math.round(
          dimensions.height * (width / dimensions.width)
        )
      );

      for (const quality of qualities) {
        const result = await ImageManipulator.manipulateAsync(
          originalUri,
          [{ resize: { width, height } }],
          {
            compress: quality,
            format: ImageManipulator.SaveFormat.JPEG,
          }
        );

        const info = await FileSystem.getInfoAsync(result.uri);

        if (!info.exists || typeof info.size !== 'number') {
          await deleteTempFile(result.uri);
          continue;
        }

        const candidate: CompressionResult = {
          uri: result.uri,
          sizeBytes: info.size,
          sizeKB: Math.round((info.size / 1024) * 100) / 100,
          width: result.width,
          height: result.height,
          targetReached: info.size <= maxBytes,
        };

        if (candidate.targetReached) {
          await deleteTempFile(best?.uri);
          return candidate;
        }

        if (!best || candidate.sizeBytes < best.sizeBytes) {
          await deleteTempFile(best?.uri);
          best = candidate;
        } else {
          await deleteTempFile(candidate.uri);
        }
      }
    }

    if (best) {
      return best;
    }

    throw new Error('Não foi possível gerar a imagem comprimida.');
  } catch (error) {
    await deleteTempFile(best?.uri);
    throw error;
  }
}