import mammoth from 'mammoth';
import type { ContentBlock, DocumentPage, ParseCallbacks } from '../types/document';
import { htmlElementToBlocks } from './htmlToBlocks';

export async function parseDocxFile(file: File, callbacks: ParseCallbacks): Promise<void> {
  const arrayBuffer = await file.arrayBuffer();

  const result = await mammoth.convertToHtml(
    { arrayBuffer },
    {
      convertImage: mammoth.images.imgElement(async (image) => {
        const base64 = await image.read('base64');
        return {
          src: `data:${image.contentType};base64,${base64}`,
        };
      }),
    }
  );

  const doc = new DOMParser().parseFromString(result.value, 'text/html');
  const allBlocks = htmlElementToBlocks(doc.body);

  // Split into sections at top-level headings or every 28 blocks
  const pages: DocumentPage[] = [];
  let currentBlocks: ContentBlock[] = [];

  for (const block of allBlocks) {
    if (block.type === 'heading' && block.level === 1 && currentBlocks.length >= 6) {
      pages.push({
        pageNumber: pages.length + 1,
        label: `SECTION ${pages.length + 1}`,
        blocks: currentBlocks,
      });
      currentBlocks = [];
    }
    currentBlocks.push(block);
    if (currentBlocks.length >= 30) {
      pages.push({
        pageNumber: pages.length + 1,
        label: `SECTION ${pages.length + 1}`,
        blocks: currentBlocks,
      });
      currentBlocks = [];
    }
  }

  if (currentBlocks.length > 0 || pages.length === 0) {
    pages.push({
      pageNumber: pages.length + 1,
      label: `SECTION ${pages.length + 1}`,
      blocks: currentBlocks,
    });
  }

  callbacks.onMetadata({
    title: file.name,
    format: 'docx',
    totalPages: pages.length,
  });

  pages.forEach((page, idx) => {
    callbacks.onPageReady(page);
    callbacks.onProgress(idx + 1, pages.length);
  });
}
