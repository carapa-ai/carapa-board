/**
 * The content of the HTML editor's help popup. This is the single list to
 * update when a card changes a key, gesture or limit of Visual or Source; each
 * row must match what the code does (see the HTML editor paragraph of
 * docs/SPEC.md). `Mod` stands for Ctrl, shown as ⌘ on macOS.
 */
export interface HtmlEditorHelpRow {
  /** Alternatives for the same action; `Mod+Z` style combos or a gesture name. */
  keys: string[];
  text: string;
}

export interface HtmlEditorHelpSection {
  title: string;
  rows: HtmlEditorHelpRow[];
}

export const HTML_EDITOR_HELP: HtmlEditorHelpSection[] = [
  {
    title: 'Selecting (Visual)',
    rows: [
      {
        keys: ['Hover'],
        text: 'Outline the element under the pointer.',
      },
      {
        keys: ['Click'],
        text: 'Select the element. A click on text selects its parent element.',
      },
      { keys: ['Esc'], text: 'Clear the selection.' },
      { keys: ['Alt+↑', '←'], text: 'Select the parent element.' },
      {
        keys: ['Alt+↓', '→'],
        text: 'Select the first child element.',
      },
      {
        keys: ['↑', '↓'],
        text: 'Select the previous or next element. At the first or last one inside its parent, continue with the parent’s neighbour.',
      },
      {
        keys: ['← → ↑ ↓'],
        text: 'In a table cell, select the neighbouring cell (↑ ↓: the same column position in the previous or next row).',
      },
      {
        keys: ['Breadcrumb'],
        text: 'The path above the page lists the selected element’s ancestors; click one to select it.',
      },
      {
        keys: ['Source toggle'],
        text: 'With an element selected, the Source toggle at the top switches to Source with that element’s HTML selected.',
      },
    ],
  },
  {
    title: 'Editing text (Visual)',
    rows: [
      {
        keys: ['Double-click', 'Enter'],
        text: 'Edit the text of the selected element (one that holds only text and inline elements) as plain text.',
      },
      {
        keys: ['Any character'],
        text: 'With an element selected and no edit open, open its text edit with the caret at the end and add the typed character there (nothing happens on an element that cannot be text-edited).',
      },
      {
        keys: ['Enter'],
        text: 'Commit the text. In a paragraph or list item with the caret at the end, it also adds the next empty one and edits it.',
      },
      {
        keys: ['Enter'],
        text: 'In the middle of a paragraph or list item, commit and insert a line break (<br>) at the caret.',
      },
      {
        keys: ['Enter'],
        text: 'In a table cell, commit and open the next cell of the row. In the last cell, add a new row after it.',
      },
      {
        keys: ['Shift+Enter'],
        text: 'In a table cell, commit and insert a line break (<br>) at the caret.',
      },
      {
        keys: ['Click elsewhere'],
        text: 'Commit the text, like Enter.',
      },
      { keys: ['Esc'], text: 'Cancel the edit and restore the text.' },
      {
        keys: ['Dictation (mic button)'],
        text: 'Insert each spoken phrase as text at the caret of the open edit, or at the end of the selected text element (it opens for editing); a space is added next to a word where needed. With no text element selected nothing is inserted. Clicking the button commits an open edit, so start dictation first and then double-click into the text to dictate at a caret position. Not available in Markdown Preview mode; no voice commands.',
      },
      {
        keys: ['Tab', 'Shift+Tab'],
        text: 'With a list item selected or being edited: indent it into the list of the item before it, or outdent it after its parent item.',
      },
    ],
  },
  {
    title: 'Elements (Visual)',
    rows: [
      {
        keys: ['Delete', 'Backspace'],
        text: 'Delete the selected element without a prompt (one undo step). The next element after it is selected, else the previous one, else its parent, so Delete can go on. html, head and body cannot be deleted.',
      },
      {
        keys: ['Mod+C'],
        text: 'Copy the selected element’s HTML exactly as it is in the file; text selected with the mouse is copied as text.',
      },
      {
        keys: ['Mod+V'],
        text: 'With an element selected: insert the clipboard as new elements after it, or in its place when it is an empty paragraph, list item or cell. A copied element comes back exactly, with its attributes, after any element it could be dragged after (a list item after a list item, a row after a row, a cell after a cell, anything else after any other element).',
      },
      {
        keys: ['Mod+V'],
        text: 'During a text edit: a word or a single line is inserted as text. Lists, tables, headings or several paragraphs are inserted as new elements after the edited one.',
      },
      {
        keys: ['Formatted paste'],
        text: 'Only paragraphs, headings, lists, quotes, code, tables, bold, italic, underline, strikethrough and links are kept. Styles, classes and images are dropped.',
      },
      {
        keys: ['Drag'],
        text: 'Select an element first, then drag it. It is dropped after the target; a blue line shows where. There is no “before” position.',
      },
      {
        keys: ['Edit link', 'Edit image'],
        text: 'The toolbar edits the href of a selected link and the src and alt of a selected image.',
      },
      {
        keys: ['Delete button'],
        text: 'The toolbar’s trash button deletes the selected element after a confirmation, then selects the next element as the key does.',
      },
    ],
  },
  {
    title: 'History and files',
    rows: [
      {
        keys: ['Mod+Z'],
        text: 'Undo the last Visual edit (up to 200 edits). A change made in Source, a reload or a refresh from disk ends the history.',
      },
      {
        keys: ['Mod+Shift+Z', 'Mod+Y'],
        text: 'Redo.',
      },
      {
        keys: ['Mod+S'],
        text: 'Save the file (Visual and Source). Nothing is saved automatically.',
      },
      {
        keys: ['Download'],
        text: 'Save the file to your device. With unsaved changes it contains the current draft.',
      },
      {
        keys: ['Print'],
        text: 'Print the document, or choose “Save as PDF” in the print dialog. Scripts of the file do not run in the printed copy.',
      },
      {
        keys: ['Send a message'],
        text: 'A message that carries this file saves unsaved changes first. If saving fails, the message is not sent.',
      },
      {
        keys: ['Chat chip'],
        text: 'The selected element shows as a chip in the chat box and is sent with your next message. Its ✕ clears the selection.',
      },
    ],
  },
  {
    title: 'Limits',
    rows: [
      {
        keys: ['Scripts'],
        text: 'Scripts of the page do not run in Visual, and relative files and content built by JavaScript do not show. Preview runs the page as it is.',
      },
      {
        keys: ['Styling'],
        text: 'There are no formatting commands and no style editing.',
      },
      {
        keys: ['Moving'],
        text: 'Only list items (Tab) and drag-and-drop move elements. Moving with the keyboard, dragging by touch and dragging several elements are not supported.',
      },
      {
        keys: ['Inserting'],
        text: 'New elements come only from Enter and from paste. Images and cells pasted as cells are not supported.',
      },
      {
        keys: ['Refused edits'],
        text: 'An edit that cannot be written safely into the file’s source (for example, an element without an end tag) is refused with a message that points to Source.',
      },
    ],
  },
];
