/*Manages parsing notes into a dictionary formatted for AnkiConnect.

Input must be the note text.
Does NOT deal with finding the note in the file.*/

import {FormatConverter} from './format'
import {AnkiConnectNote, AnkiConnectNoteAndID} from './interfaces/note-interface'
import {FIELDS_DICT, FROZEN_FIELDS_DICT} from './interfaces/field-interface'
import {FileData} from './interfaces/settings-interface'
import {resetFootnoteState, consumeFieldFootnotesHtml} from './footnotes'

const TAG_PREFIX: string = "Tags: "
export const TAG_SEP: string = " "
export const ID_REGEXP_STR: string = String.raw`\n?(?:<!--)?(?:ID: (\d+).*)`
export const TAG_REGEXP_STR: string = String.raw`(Tags: .*)`
const OBS_TAG_REGEXP: RegExp = /#(\w+)/g
const ANKI_CLOZE_REGEXP: RegExp = /{{c\d+::[\s\S]+?}}/

export const CLOZE_ERROR: number = 42
export const NOTE_TYPE_ERROR: number = 69

function has_clozes(text: string): boolean {
    return ANKI_CLOZE_REGEXP.test(text)
}

function note_has_clozes(note: AnkiConnectNote): boolean {
    for (let i in note.fields) {
        if (has_clozes(note.fields[i] || "")) {
            return true
        }
    }
    return false
}

export function formatFields(fields: Record<string, string>, note_type: string, curly_cloze: boolean, highlights_to_cloze: boolean, formatter: FormatConverter): Record<string, string> {

    resetFootnoteState();

    const targetFootnotesField = (formatter.footnotes_field || "").trim();
    const hasFootnotesField = targetFootnotesField !== "" && Object.prototype.hasOwnProperty.call(fields, targetFootnotesField);

    let extractedFootnotesHtml = "";
    let totalFootnotesCount = 0;

    const buildAccordion = (content: string, count: number): string => {
        const label = count === 1 ? "Footnote" : "Footnotes";
        return `
<details class="footnotes-details" data-count="${count}">
  <summary class="footnotes-summary">
    <span class="footnotes-summary-text">${label} (${count})</span>
  </summary>
  <div class="footnotes-body">
    <section class="footnotes">
      <ol class="footnotes-list">
${content}
      </ol>
    </section>
  </div>
</details>`.trim();
    };

    for (let key in fields) {
        let formattedField = formatter.format(
            (fields[key] || "").trim(),
            note_type.includes("Cloze") && curly_cloze, highlights_to_cloze
        ).trim();

        const fieldFootnotes = consumeFieldFootnotesHtml();

        if (fieldFootnotes) {
            const liCount = (fieldFootnotes.match(/<li id="fn-/g) || []).length;

            if (hasFootnotesField) {
                totalFootnotesCount += liCount;
                extractedFootnotesHtml += (extractedFootnotesHtml ? "\n" : "") + fieldFootnotes;
            } else {
                formattedField += "\n\n" + buildAccordion(fieldFootnotes, liCount);
            }
        }

        fields[key] = formattedField;
    }

    if (hasFootnotesField && extractedFootnotesHtml) {
        fields[targetFootnotesField] = buildAccordion(extractedFootnotesHtml, totalFootnotesCount);
    }

    return fields;
}

export function parseNoteBody(
    note_type: string, identifier: number | null, tags: string[], fields: Record<string, string>,
    deck: string, url: string, frozen_fields_dict: FROZEN_FIELDS_DICT, data: FileData, context: string,
    formatter: FormatConverter,
    block_id?: string
): AnkiConnectNoteAndID {
    let template = JSON.parse(JSON.stringify(data.template))
    template["modelName"] = note_type
    template["fields"] = fields

    const file_link_fields = data.file_link_fields
    if (url) {
        formatter.format_note_with_url(template, url, file_link_fields[note_type] || "", block_id)
    }

    if (Object.keys(frozen_fields_dict).length) {
        formatter.format_note_with_frozen_fields(template, frozen_fields_dict)
    }

    if (context) {
        const context_field = data.context_fields[note_type]
        if (context_field) {
            template["fields"][context_field] += context
        }
    }

    if (note_type.includes("Cloze") && !(note_has_clozes(template))) {
        identifier = CLOZE_ERROR //An error code that says "don't add this note!"
    }

    if (data.add_obs_tags) {
        for (let key in template["fields"]) {
            for (let match of template["fields"][key].matchAll(OBS_TAG_REGEXP)) {
                tags.push(match[1])
                template["fields"][key] = template["fields"][key].replace(OBS_TAG_REGEXP, "")
            }
        }
    }

    template["tags"].push(...tags)
    template["deckName"] = deck

    return {note: template, identifier: identifier}
}

export abstract class AbstractNote {
    text: string
    split_text: string[]
    current_field_num: number
    delete: boolean
    identifier: number | null
    tags: string[]
    note_type: string
    field_names!: string[]
    current_field!: string
    ID_REGEXP: RegExp = /(?:<!--)?ID: (\d+)/
    formatter!: FormatConverter
    curly_cloze!: boolean
    highlights_to_cloze!: boolean
    no_note_type: boolean

    constructor(note_text: string, fields_dict: FIELDS_DICT, curly_cloze: boolean, highlights_to_cloze: boolean, formatter: FormatConverter) {
        this.text = note_text.trim()
        this.current_field_num = 0
        this.delete = false
        this.no_note_type = false
        this.split_text = this.getSplitText()
        this.identifier = this.getIdentifier()
        this.tags = this.getTags()
        this.note_type = this.getNoteType()

        if (!(fields_dict.hasOwnProperty(this.note_type))) {
            this.no_note_type = true
            return
        }

        this.field_names = fields_dict[this.note_type] || []
        this.current_field = this.field_names[0] || ""
        this.formatter = formatter
        this.curly_cloze = curly_cloze
        this.highlights_to_cloze = highlights_to_cloze
    }

    abstract getSplitText(): string[]

    abstract getIdentifier(): number | null

    abstract getTags(): string[]

    abstract getNoteType(): string

    abstract getFields(): Record<string, string>

    parse(deck: string, url: string, frozen_fields_dict: FROZEN_FIELDS_DICT, data: FileData, context: string): AnkiConnectNoteAndID {
        if (this.no_note_type) {
            let template = JSON.parse(JSON.stringify(data.template))
            template["modelName"] = this.note_type
            return {note: template, identifier: NOTE_TYPE_ERROR}
        }
        return parseNoteBody(this.note_type, this.identifier, this.tags, this.getFields(), deck, url, frozen_fields_dict, data, context, this.formatter)
    }
}

export class Note extends AbstractNote {
    getSplitText(): string[] {
        return this.text.split("\n")
    }

    getIdentifier(): number | null {
        if (this.ID_REGEXP.test(this.split_text[this.split_text.length - 1] || "")) {
            return parseInt(this.ID_REGEXP.exec(this.split_text.pop() || "")?.[1] || "")
        } else {
            return null
        }
    }

    getTags(): string[] {
        const lastLine = this.split_text[this.split_text.length - 1] || "";
        const tag_match = lastLine.match(/^(?:<!--)?Tags: (.*?)(?:-->)?\s*$/);

        if (tag_match) {
            this.split_text.pop();
            return tag_match[1]!.split(TAG_SEP);
        } else {
            return [];
        }
    }

    getNoteType(): string {
        return this.split_text[0] || ""
    }

    fieldFromLine(line: string): [string, string] {
        for (let field of this.field_names) {
            if (line.startsWith(field + ":")) {
                return [line.slice((field + ":").length), field]
            }
        }
        return [line, this.current_field]
    }

    getFields(): Record<string, string> {
        let fields: Record<string, string> = {}
        for (let field of this.field_names) {
            fields[field] = ""
        }
        for (let line of this.split_text.slice(1)) {
            [line, this.current_field] = this.fieldFromLine(line)
            fields[this.current_field] += line + "\n"
        }
        return formatFields(fields, this.note_type, this.curly_cloze, this.highlights_to_cloze, this.formatter)
    }
}

export class InlineNote extends AbstractNote {
    static TAG_REGEXP: RegExp = /(?:<!--)?Tags: (.*?)(?:-->)?\s*$/;
    static ID_REGEXP: RegExp = /(?:<!--)?ID: (\d+)/;
    static TYPE_REGEXP: RegExp = /\[(.*?)]/;

    getSplitText(): string[] {
        return this.text.split(" ")
    }

    getIdentifier(): number | null {
        const result = this.text.match(InlineNote.ID_REGEXP)
        if (result) {
            this.text = this.text.slice(0, result.index).trim()
            return parseInt(result[1] || "")
        } else {
            return null
        }
    }

    getTags(): string[] {
        const result = this.text.match(InlineNote.TAG_REGEXP)
        if (result) {
            this.text = this.text.slice(0, result.index).trim()
            return result[1]!.split(TAG_SEP)
        } else {
            return []
        }
    }

    getNoteType(): string {
        const result = this.text.match(InlineNote.TYPE_REGEXP)
        this.text = this.text.slice(result!.index! + result![0]!.length)
        return result![1] || ""
    }

    getFields(): Record<string, string> {
        let fields: Record<string, string> = {}
        for (let field of this.field_names) {
            fields[field] = ""
        }
        for (let word of this.text.split(" ")) {
            for (let field of this.field_names) {
                if (word === field + ":") {
                    this.current_field = field
                    word = ""
                }
            }
            fields[this.current_field] += word + " "
        }
        return formatFields(fields, this.note_type, this.curly_cloze, this.highlights_to_cloze, this.formatter)
    }
}

export class RegexNote {
    match: RegExpMatchArray
    note_type: string
    identifier: number | null
    tags: string[]
    field_names: string[]
    curly_cloze: boolean
    highlights_to_cloze: boolean
    formatter: FormatConverter
    custom_deck: string | null = null
    block_id: string | null = null

    constructor(
        match: RegExpMatchArray,
        note_type: string,
        fields_dict: FIELDS_DICT,
        tags: boolean,
        id: boolean,
        curly_cloze: boolean,
        highlights_to_cloze: boolean,
        formatter: FormatConverter
    ) {
        this.match = match
        this.note_type = note_type

        this.identifier = id ? parseInt(this.match.pop() || "") : null

        this.tags = tags ? (this.match.pop()?.slice(TAG_PREFIX.length).split(TAG_SEP) || []) : []

        if (this.match.groups) {

            if (this.match.groups.tags) {
                const extractedTags = this.match.groups.tags
                    .split(/[\s,]+/)
                    .map(t => t.trim())
                    .filter(t => t !== "")

                this.tags.push(...extractedTags)
            }

            if (this.match.groups.deck) {
                const extractedDeck = this.match.groups.deck.trim()
                if (extractedDeck) {
                    this.custom_deck = extractedDeck
                }
            }

            const rawBlock = this.match.groups.blockID || this.match.groups.block_id;
            if (rawBlock) {
                this.block_id = rawBlock.trim();
            }
        }

        this.field_names = fields_dict[note_type] || []
        this.curly_cloze = curly_cloze
        this.formatter = formatter
        this.highlights_to_cloze = highlights_to_cloze
    }

    getFields(): Record<string, string> {
        let fields: Record<string, string> = {};
        for (let field of this.field_names) {
            fields[field] = "";
        }

        const groups = this.match.groups;
        const targetFootnotesField = (this.formatter.footnotes_field || "").trim();

        if (groups && Object.keys(groups).some(g => this.field_names.includes(g))) {
            for (let field of this.field_names) {
                if (field === targetFootnotesField) continue;

                if (groups[field] !== undefined) {
                    fields[field] = groups[field] || "";
                }
            }
        } else {
            const metadataGroups = new Set(['blockID', 'block_id', 'tags', 'deck']);
            const sliced = this.match.slice(1);
            let fieldIdx = 0;

            for (let idx = 0; idx < sliced.length; idx++) {
                while (fieldIdx < this.field_names.length && this.field_names[fieldIdx] === targetFootnotesField) {
                    fieldIdx++;
                }
                const field = this.field_names[fieldIdx++];
                if (field && !metadataGroups.has(field)) {
                    fields[field] = sliced[idx] || "";
                }
            }
        }

        return formatFields(fields, this.note_type, this.curly_cloze, this.highlights_to_cloze, this.formatter);
    }

    parse(deck: string, url: string = "", frozen_fields_dict: FROZEN_FIELDS_DICT, data: FileData, context: string): AnkiConnectNoteAndID {
        const finalDeck = this.custom_deck ? this.custom_deck : deck;

        return parseNoteBody(
            this.note_type,
            this.identifier,
            this.tags,
            this.getFields(),
            finalDeck,
            url,
            frozen_fields_dict,
            data,
            context,
            this.formatter,
            this.block_id || undefined
        )
    }
}
