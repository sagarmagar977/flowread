import { marked } from 'marked';
import type { ContentBlock, DocumentPage, ParseCallbacks } from '../types/document';
import { htmlElementToBlocks } from './htmlToBlocks';

const LINES_PER_VIRTUAL_PAGE = 45;

export async function parseMarkdownFile(file: File, callbacks: ParseCallbacks): Promise<void> {
  const raw = await file.text();
  const html = await marked.parse(raw, { gfm: true, breaks: false });
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const allBlocks = htmlElementToBlocks(doc.body);

  const pages = chunkBlocksIntoPages(allBlocks, 24);
  callbacks.onMetadata({
    title: file.name,
    format: 'md',
    totalPages: pages.length,
  });

  pages.forEach((page, idx) => {
    callbacks.onPageReady(page);
    callbacks.onProgress(idx + 1, pages.length);
  });
}

export async function parseTextFile(file: File, callbacks: ParseCallbacks): Promise<void> {
  const raw = await file.text();
  const normalized = raw.replace(/\r\n/g, '\n');
  const rawParagraphs = normalized.split(/\n{2,}/);

  const allBlocks: ContentBlock[] = [];

  for (const chunk of rawParagraphs) {
    const lines = chunk
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0);

    if (lines.length === 0) continue;

    // Preserve bullet lists if every line starts with a list marker
    const isList = lines.every((l) => /^([-*•▪]|\d+[.)])\s+/.test(l));
    if (isList) {
      for (const l of lines) {
        const match = l.match(/^([-*•▪]|\d+[.)])\s+(.*)$/);
        if (match) {
          allBlocks.push({
            type: 'list-item',
            bullet: match[1] === '-' || match[1] === '*' ? '•' : match[1],
            runs: [{ text: match[2] }],
          });
        }
      }
      continue;
    }

    // Heuristic heading: short single line in Title Case or ALL CAPS
    if (lines.length === 1 && lines[0].length <= 72 && !/[.!?]$/.test(lines[0])) {
      allBlocks.push({
        type: 'heading',
        level: 2,
        runs: [{ text: lines[0] }],
      });
      continue;
    }

    // Unwrap hard-wrapped lines into a smooth portrait paragraph
    const joined = lines.join(' ').replace(/\s+/g, ' ').trim();
    allBlocks.push({
      type: 'paragraph',
      runs: [{ text: joined }],
    });
  }

  const pages = chunkBlocksIntoPages(allBlocks, LINES_PER_VIRTUAL_PAGE);
  callbacks.onMetadata({
    title: file.name,
    format: 'txt',
    totalPages: pages.length,
  });

  pages.forEach((page, idx) => {
    callbacks.onPageReady(page);
    callbacks.onProgress(idx + 1, pages.length);
  });
}

function chunkBlocksIntoPages(blocks: ContentBlock[], maxBlocksPerPage: number): DocumentPage[] {
  if (blocks.length === 0) {
    return [{ pageNumber: 1, label: 'SECTION 1', blocks: [] }];
  }
  const pages: DocumentPage[] = [];
  for (let i = 0; i < blocks.length; i += maxBlocksPerPage) {
    const pageNumber = pages.length + 1;
    pages.push({
      pageNumber,
      label: `SECTION ${pageNumber}`,
      blocks: blocks.slice(i, i + maxBlocksPerPage),
    });
  }
  return pages;
}
