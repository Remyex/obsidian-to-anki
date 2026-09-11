import { ShowdownExtension, Converter } from 'showdown';
import { obsidianCallouts } from './callouts';

let noteFootnoteCounter = 1;
let noteFootnoteIndexMap = new Map<string, number>();

let currentFieldFootnotesHtml = '';

export function resetFootnoteState(): void {
    noteFootnoteCounter = 1;
    noteFootnoteIndexMap.clear();
    currentFieldFootnotesHtml = '';
}

export function consumeFieldFootnotesHtml(): string {
    const html = currentFieldFootnotesHtml;
    currentFieldFootnotesHtml = '';
    return html;
}

export function decensorFootnotes(decensorFn: (html: string) => string): void {
    if (currentFieldFootnotesHtml) {
        currentFieldFootnotesHtml = decensorFn(currentFieldFootnotesHtml);
    }
}

const footnoteSubConverter = new Converter({
    simplifiedAutoLink: true,
    literalMidWordUnderscores: true,
    tables: true,
    tasklists: true,
    simpleLineBreaks: false,
    requireSpaceBeforeHeadingText: true,
    ghCodeBlocks: true,
    disableForced4SpacesIndentedSublists: true,
    extensions: [obsidianCallouts]
});

function prepareFootnoteMarkdown(rawContent: string): string {
    const lines = rawContent.split('\n');
    if (lines.length <= 1) return rawContent.trim();

    const firstLine = lines[0] ?? '';
    const unindentedLines = lines.slice(1).map(line => line.replace(/^(?:\t| {1,4})/, ''));
    const dedented: string[] = [firstLine, ...unindentedLines];

    const processedLines: string[] = [];
    let prev: string | null = null;

    for (const current of dedented) {
        const isListItem = /^[ \t]*([-*+]|\d+\.)[ \t]+/.test(current);
        if (isListItem && prev !== null) {
            const prevIsListItem = /^[ \t]*([-*+]|\d+\.)[ \t]+/.test(prev);
            const prevIsBlank = prev.trim() === '';
            if (!prevIsListItem && !prevIsBlank) {
                processedLines.push('');
            }
        }
        processedLines.push(current);
        prev = current;
    }
    return processedLines.join('\n').trim();
}

function injectBackref(html: string, backrefHtml: string): string {
    if (/<\/(?:ul|ol)>\s*$/i.test(html)) {
        return html.replace(/(<\/li>\s*<\/(?:ul|ol)>\s*)$/i, ` ${backrefHtml}$1`);
    }
    if (/<\/p>\s*$/i.test(html)) {
        return html.replace(/(<\/p>\s*)$/i, ` ${backrefHtml}$1`);
    }
    return `${html} ${backrefHtml}`;
}

export const obsidianFootnotes: ShowdownExtension[] = [
    {
        type: 'lang',
        filter: function (text: string): string {
            currentFieldFootnotesHtml = '';

            const lines = text.split('\n');
            const newLines: string[] = [];
            const footnoteDefs = new Map<string, string>();

            let currentId: string | null = null;
            let currentContent: string[] = [];

            for (let i = 0; i < lines.length; i++) {
                const line = lines[i];
                if (line === undefined) continue;

                const defMatch = line.match(/^[ \t]*\[\^([^\]]+)]:[ \t]*(.*)/);
                if (defMatch && defMatch[1] !== undefined && defMatch[2] !== undefined) {
                    if (currentId) {
                        footnoteDefs.set(currentId, currentContent.join('\n'));
                    }
                    currentId = defMatch[1].trim();
                    currentContent = [defMatch[2]];
                    continue;
                }

                if (currentId) {
                    const isIndented = /^[ \t]+/.test(line);
                    const isBlank = line.trim() === '';
                    let nextLineIsIndented = false;
                    if (isBlank) {
                        for (let j = i + 1; j < lines.length; j++) {
                            const nextLine = lines[j];
                            if (nextLine === undefined || nextLine.trim() === '') continue;
                            if (/^[ \t]+/.test(nextLine) && !/^[ \t]*\[\^([^\]]+)]:/.test(nextLine)) {
                                nextLineIsIndented = true;
                            }
                            break;
                        }
                    }

                    if (isIndented || (isBlank && nextLineIsIndented)) {
                        currentContent.push(line);
                        continue;
                    } else {
                        footnoteDefs.set(currentId, currentContent.join('\n'));
                        currentId = null;
                        currentContent = [];
                        newLines.push(line);
                    }
                } else {
                    newLines.push(line);
                }
            }

            if (currentId) {
                footnoteDefs.set(currentId, currentContent.join('\n'));
            }

            let cleanedText = newLines.join('\n');

            let inlineCounter = 0;
            cleanedText = cleanedText.replace(/\^\[((?:[^\[\]]|\[[^\]]*])+?)]/g, (_match, inlineContent: string) => {
                const inlineId = `__inline_${inlineCounter++}`;
                footnoteDefs.set(inlineId, inlineContent.trim());
                return `[^${inlineId}]`;
            });

            if (footnoteDefs.size === 0) {
                return text;
            }

            cleanedText = cleanedText.replace(/\[\^([^\]]+)](?!:)/g, (match, id: string) => {
                const cleanId = id.trim();
                if (!footnoteDefs.has(cleanId)) return match;

                if (!noteFootnoteIndexMap.has(cleanId)) {
                    noteFootnoteIndexMap.set(cleanId, noteFootnoteCounter++);
                }
                const num = noteFootnoteIndexMap.get(cleanId);

                const scrollScript = `
                    var el = document.getElementById('fn-${num}');
                    if (el) {
                        var det = el.closest('details');
                        if (det) det.open = true;
                        el.scrollIntoView({behavior: 'smooth', block: 'center'});
                        el.classList.add('footnote-highlight');
                        setTimeout(function(){ el.classList.remove('footnote-highlight'); }, 1500);
                    }
                `.replace(/\s+/g, ' ').trim();

                return `<sup class="footnote-ref" id="fnref-${num}"><a href="javascript:void(0);" onclick="${scrollScript}" class="footnote-ref-link" title="Jump to footnote" style="text-decoration:none;">[${num}]</a></sup>`;
            });

            const listItems: string[] = [];

            footnoteDefs.forEach((rawContent, cleanId) => {
                if (!noteFootnoteIndexMap.has(cleanId)) return;

                const num = noteFootnoteIndexMap.get(cleanId);
                const preparedMarkdown = prepareFootnoteMarkdown(rawContent);

                const strictLineBreaks = Boolean((window as any).app?.vault?.getConfig('strictLineBreaks'));
                footnoteSubConverter.setOption('simpleLineBreaks', !strictLineBreaks);

                let formattedContent = footnoteSubConverter.makeHtml(preparedMarkdown).trim();

                formattedContent = formattedContent.replace(/<p>\s*<\/p>/gi, '');
                formattedContent = formattedContent.replace(/<anki-mathjax([^>]*)>([\s\S]*?)<\/anki-mathjax>/gi, (_match, attrs: string, math: string) => {
                    return `<anki-mathjax${attrs}>${math.replace(/&amp;/g, '&')}</anki-mathjax>`;
                });
                formattedContent = formattedContent
                    .replace(/<br\s*\/?>\s*(<anki-mathjax[^>]*block="true"[^>]*>)/gi, '$1')
                    .replace(/(<\/anki-mathjax>)\s*<br\s*\/?>/gi, '$1');
                formattedContent = formattedContent.replace(/<li>\s*<p>([\s\S]*?)<\/p>\s*<\/li>/gi, '<li>$1</li>');
                formattedContent = formattedContent.replace(/^<p>([\s\S]*?)<\/p>/i, '$1');

                const backrefScript = `
                    var el = document.getElementById('fnref-${num}');
                    if (el) {
                        el.scrollIntoView({behavior: 'smooth', block: 'center'});
                        el.classList.add('footnote-highlight');
                        setTimeout(function(){ el.classList.remove('footnote-highlight'); }, 1500);
                    }
                `.replace(/\s+/g, ' ').trim();

                const backref = `<a href="javascript:void(0);" onclick="${backrefScript}" class="footnote-backref" role="doc-backlink" title="Jump back to text" aria-label="Jump back to text">↩</a>`;
                const finalContent = injectBackref(formattedContent, backref);

                listItems.push(`<li id="fn-${num}" class="footnote-item" data-footnote-num="${num}">${finalContent}</li>`);
            });

            currentFieldFootnotesHtml = listItems.join('\n');

            return cleanedText.trim();
        }
    }
];
