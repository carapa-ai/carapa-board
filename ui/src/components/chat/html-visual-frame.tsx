import { useEffect, useMemo, useRef, useState } from 'react';
import type { MutableRefObject, RefObject } from 'react';
import i18next from 'i18next';
import { Redo2, Trash2, Undo2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ToolbarIconButton } from './workspace-toolbar';
import {
  canDeleteElement,
  outerRanges,
  type TextCaret,
} from './html-source-patch';
import {
  annotateSourceIds,
  DOCUMENT_ROOT_TAGS,
  formatLineRange,
  INLINE_TAGS,
  ITEM_TAGS,
  NON_EDITABLE_TAGS,
  SOURCE_ID_ATTRIBUTE,
  sourceChain,
  TABLE_PART_TAGS,
  type HtmlSourceMap,
  type SourceElement,
} from './html-source-map';

const BRIDGE_SOURCE = 'carapa-html-visual';

export interface VisualScroll {
  x: number;
  y: number;
}

type BridgeMessage =
  | { type: 'ready' }
  | { type: 'scroll'; x: number; y: number }
  | { type: 'select'; id: string | null }
  | { type: 'editing'; active: boolean }
  | { type: 'paste'; id: string; html: string; text: string }
  | { type: 'copy'; id: string; ok: boolean }
  | {
      type: 'edit';
      id: string;
      shape: string;
      texts: string[];
      /** Enter at the end of the text: the next element is wanted. */
      insert: boolean;
      /** Enter with the caret inside the text: a line break is wanted there. */
      caret: TextCaret | null;
      /** A structured paste ended the edit: the clipboard strings, as data. */
      paste: VisualPaste | null;
      /** Tab / Shift+Tab in a list item: it is to be indented / outdented. */
      move: VisualMove | null;
    }
  | { type: 'cancel'; id: string }
  | { type: 'again' }
  | { type: 'noTarget' }
  | { type: 'command'; name: VisualCommand }
  | { type: 'move'; id: string; target: string };

export type VisualMove = 'indent' | 'outdent';

export type VisualCommand = 'undo' | 'redo' | 'save' | 'delete' | VisualMove;

/** What a structured paste in the frame carries: clipboard strings only. */
export interface VisualPaste {
  html: string;
  text: string;
  /** `replace`: the element has no text (left) to keep, else `after`. */
  mode: 'after' | 'replace';
}

/**
 * The only script that runs in a Visual frame. It reports `ready` and the
 * scroll position (so a re-render can restore it: the sandboxed frame's scroll
 * cannot be read from the parent), keeps clicks and forms inert, and handles
 * selection: hover and click report only an element id, and the parent sends
 * back the id to outline. Outlines are `position:fixed` overlays under the
 * root element, so they never change the page layout.
 *
 * Text editing: double-click, or Enter on the selection, makes an element that
 * holds only text and inline elements `contenteditable="plaintext-only"`.
 * Enter or blur reports the id, a shape string and the value of every text
 * node (data only: the parent writes them escaped); Escape restores the
 * element (`cancel` tells the parent). If the parent rejects the edit it sends
 * `revert`. Enter with the caret at the end of the text of a paragraph or list
 * item sets `insert` on the edit message: a flag only, the parent builds any
 * new markup. Enter with a collapsed caret elsewhere in such an element sets
 * `caret` instead (text node index and offset, data only): the parent writes a
 * `<br>` there. In a table cell plain Enter always sets `insert` (the parent
 * opens the next cell or adds a row) and Shift+Enter sets `caret`. A `paste` (or a `drop` of text or HTML) while
 * an edit is open is classified from the clipboard alone: `text/html` is
 * parsed with an inert DOMParser, never inserted. A structured one (list, table,
 * heading, quote, pre, two or more blocks or a line break between text; without
 * HTML, text with a line break) is not inserted: it commits the edit like a blur
 * and the `edit` message carries the clipboard strings as `paste` (data only,
 * each at most 500 KiB, else both are empty) with `pasteMode`; the parent
 * rebuilds the markup from a parse. Anything else is left to the browser.
 * A `paste` with an element selected and no edit open (and no input or
 * editable element focused) is never inserted by the browser: any clipboard
 * content with text or HTML (an empty one, such as an image alone, is ignored) goes to the parent as a `paste` message (`id` of the selection and
 * the two strings, same limits), which builds the markup itself.
 * Text highlighted with the mouse (no edit open, a non-collapsed selection with
 * a non-whitespace character) is the browser's own copy: the frame returns from
 * `copy` without `preventDefault` and posts nothing, and a `click` that ends a
 * drag (a click with a repeat count whose press and release land on different
 * elements, so the click itself lands on their common ancestor) clears the
 * element selection (`select` with a null id) instead of selecting that
 * ancestor. A plain click selects as usual: it collapses the selection, or
 * lands on text that was already highlighted at mouse down (then the selection
 * is unchanged). The second click of a double click (and any later one) always
 * selects: its press and release land on the same element, the browser
 * highlights the word before it, and the text edit that follows needs the
 * element selected.
 * A `copy` with an element selected and no edit open (and no input or
 * editable element focused) writes the element to the clipboard: `text/html`
 * is its outer HTML as it is in the draft and `text/plain` the text content of
 * the frame's own element, minus scripts and styles. The frame has no access
 * to the file, so the parent sends the draft and the range of every element
 * once the document is ready (`source`, data only); the frame slices it in the
 * `copy` event. It calls `clipboardData.setData` synchronously there, which
 * needs no clipboard permission and no user-activation hand-over to the parent
 * (a parent-side `navigator.clipboard.write` would depend on both, for a
 * sandboxed frame). Which element is selected is taken from the frame's own
 * last click, `Esc` or arrow key, not from the parent's `highlight`, which
 * arrives a moment later: a copy right after a click must already work. The
 * frame then reports `copy` (`id` and whether the write worked) so the parent
 * can confirm it and remember the bytes for an exact paste back. The draft
 * going to the frame is the user's own; the frame only sets clipboard data.
 * Arrow keys (no Ctrl, Meta or Shift; no input or editable element focused) with
 * an element selected and no edit open only change the selection, by `select`
 * like a click: Up/Down the previous/next sibling (implied wrappers looked
 * through, else the parent's sibling, upwards), Left the parent, Right the
 * first child; in a `td`/`th` Left/Right/Up/Down move between cells (same cell
 * index in the neighbouring row); Alt+ArrowDown the first child. Never `html`,
 * `body` or anything in `head`; the new element is scrolled into view.
 * Tab and Shift+Tab (no Ctrl, Alt or Meta) with a list item selected, or in
 * the open edit of one, ask the parent to indent or outdent it: a `command`
 * named `indent` or `outdent`, or `move` on the `edit` message, which commits
 * the text first. Flags only; the parent moves the source. In any other
 * element Tab keeps the browser's behaviour.
 * Drag to move: with no edit open, the selected element (not `html`, `head`,
 * `body`, a table part such as `tbody`, or anything in `head`) is made
 * `draggable` in the rendered copy. While it is dragged, the innermost element
 * under the pointer that may take it (a list item after a list item, a row
 * after a row, a cell after a cell, any other element after any other element
 * outside lists and tables; never itself, what it contains or its previous
 * sibling) gets a drop line along its bottom edge (right edge for a cell),
 * drawn in the overlay. A drop on it posts `move` with the two ids, data only;
 * the parent checks the rules again and moves the source. A drop anywhere else
 * does nothing, and with no element drag in progress drops are still ignored.
 * Until the new element opens (or 1.5 s pass),
 * an Enter in the frame, which no longer or not yet holds an edit, is
 * swallowed and reported as `again`; the parent ends that wait with `release`
 * (or `revert`) when no element is going to open. The parent can also send `insertText`
 * (dictation): `text`, a string of 1 to 2000 characters (anything else is ignored), is
 * inserted as a text node at the caret of the open edit, replacing the selected range (never as
 * HTML); a single space is added before it when the character before the caret is not
 * whitespace and after it when the character after the selection is not whitespace (none next to
 * closing punctuation), and the caret ends after it. A caret between elements moves into the
 * neighbouring text node first, so the element keeps its shape. With no edit open, the selected element
 * is opened first, caret at the end, when it can be text-edited; otherwise the frame posts
 * `noTarget` (no data) and inserts nothing. The parent can also send `startEdit` with an
 * element id to open an edit (the new element after such an insertion, or the
 * same element after a break, with the index of the text node whose start gets
 * the caret); an
 * empty paragraph, list item or cell may be edited too (the rendered copy
 * gives it a minimum height, so it can be hit and shows the caret). Undo, redo and save keys are
 * forwarded, since key events in the frame do not reach the parent. `editing`
 * tells the parent whether an edit is open, so it does not re-render the frame
 * under it.
 */
function bridgeScript(scroll: VisualScroll, opening: boolean): string {
  return `(function(){
var S=${JSON.stringify({ x: scroll.x, y: scroll.y })},A=${JSON.stringify(SOURCE_ID_ATTRIBUTE)},INL=${JSON.stringify([...INLINE_TAGS])},NON=${JSON.stringify([...NON_EDITABLE_TAGS])},ITEM=${JSON.stringify([...ITEM_TAGS])},ROOT=${JSON.stringify([...DOCUMENT_ROOT_TAGS, ...TABLE_PART_TAGS])},drag=null,dg=null,sel=null,want=null,D=null,R={},hov=null,ed=null,pend=null,wait=false,own=false;
function hold(){wait=true;setTimeout(function(){wait=false;},1500);}
if(${JSON.stringify(opening)})hold();
function post(m){m.source=${JSON.stringify(BRIDGE_SOURCE)};parent.postMessage(m,'*');}
function owner(n){return n&&n.closest?n.closest('['+A+']'):null;}
function box(css){var b=document.createElement('carapa-visual-box');b.style.cssText='all:initial;position:fixed;display:none;box-sizing:border-box;pointer-events:none;'+css;return b;}
var host=document.createElement('carapa-visual-overlay');
host.style.cssText='all:initial;display:block;position:fixed;top:0;left:0;width:0;height:0;pointer-events:none;z-index:2147483647';
var hb=box('outline:1px dashed #2563eb;outline-offset:-1px;background:rgba(37,99,235,.08)');
var sb=box('outline:2px solid #2563eb;outline-offset:-2px');
var lb=document.createElement('carapa-visual-label');
lb.style.cssText='all:initial;position:absolute;left:0;display:block;background:#2563eb;color:#fff;font:11px/16px monospace;padding:0 4px;white-space:nowrap;pointer-events:none';
var ib=box('background:#2563eb');
sb.appendChild(lb);host.appendChild(hb);host.appendChild(sb);host.appendChild(ib);document.documentElement.appendChild(host);
function place(b,el){if(!el||!el.isConnected){b.style.display='none';return null;}var r=el.getBoundingClientRect();var s=b.style;s.display='block';s.left=r.left+'px';s.top=r.top+'px';s.width=r.width+'px';s.height=r.height+'px';return r;}
function grp(t){return t==='li'?'l':t==='tr'?'r':t==='td'||t==='th'?'c':ROOT.indexOf(t)>=0?'':'o';}
function mark(){
var w=!ed&&sel&&sel.isConnected&&grp(sel.localName)&&!sel.closest('head')?sel:null;
if(w===(dg&&dg.el))return;
if(dg){if(dg.attr===null)dg.el.removeAttribute('draggable');else dg.el.setAttribute('draggable',dg.attr);dg=null;}
if(w){dg={el:w,attr:w.getAttribute('draggable')};w.setAttribute('draggable','true');}
}
function drop(m,x){
var g=grp(m.localName);
if(!x||m.contains(x))return null;
for(var e=x;e;e=owner(e.parentElement)){
if(e.closest('head'))return null;
var h=grp(e.localName);
if(h===g)return m.previousElementSibling===e?null:e;
if(g==='o'&&h!=='o')return null;
}
return null;
}
function line(t){
if(!t||!t.isConnected){ib.style.display='none';return;}
var r=t.getBoundingClientRect(),c=grp(t.localName)==='c',s=ib.style;
s.display='block';s.left=(c?r.right-1:r.left)+'px';s.top=(c?r.top:r.bottom-1)+'px';s.width=(c?2:r.width)+'px';s.height=(c?r.height:2)+'px';
}
function draw(){mark();line(drag&&drag.target);place(hb,hov===sel?null:hov);var r=place(sb,sel);if(r){lb.textContent='<'+sel.localName+'>';lb.style.top=(r.top<16?0:-16)+'px';}}
function editable(el){
if(NON.indexOf(el.localName)>=0)return false;
if(!el.firstChild&&ITEM.indexOf(el.localName)>=0)return true;
var t=false;
function ok(n){for(var c=n.firstChild;c;c=c.nextSibling){if(c.nodeType===3)t=true;else if(c.nodeType===1&&(INL.indexOf(c.localName)<0||!ok(c)))return false;}return true;}
return ok(el)&&t;
}
function tn(el){var a=[];(function w(n){for(var c=n.firstChild;c;c=c.nextSibling){if(c.nodeType===3)a.push(c);else if(c.nodeType===1)w(c);}})(el);return a;}
function begin(el,at){
if(ed||!el||!editable(el))return;
pend=null;wait=false;
ed={el:el,id:el.getAttribute(A),html:el.innerHTML,attr:el.getAttribute('contenteditable')};
el.setAttribute('contenteditable','plaintext-only');
if(el.contentEditable!=='plaintext-only')el.setAttribute('contenteditable','true');
el.focus();
post({type:'editing',active:true});
draw();
var s=getSelection();
if(at==='end'||!s.rangeCount||!el.contains(s.anchorNode)){var r=document.createRange();r.selectNodeContents(el);r.collapse(false);s.removeAllRanges();s.addRange(r);}
var t=typeof at==='number'?tn(el)[at]:null;
if(t){var q=document.createRange();q.setStart(t,0);q.collapse(true);s.removeAllRanges();s.addRange(q);}
}
function snap(c,o){
if(c.nodeType===3)return[c,o];
var p=c.childNodes[o-1],q=c.childNodes[o],a=p&&(p.nodeType===3?[p]:tn(p));
if(a&&a.length)return[a[a.length-1],a[a.length-1].length];
a=q&&(q.nodeType===3?[q]:tn(q));
return a&&a.length?[a[0],0]:[c,o];
}
function dictate(t){
if(!ed){
if(!sel||!sel.isConnected||!editable(sel)){post({type:'noTarget'});return;}
begin(sel,'end');
if(!ed)return;
}
var s=getSelection(),r=s.rangeCount&&ed.el.contains(s.anchorNode)&&ed.el.contains(s.focusNode)?s.getRangeAt(0):null;
if(!r){r=document.createRange();r.selectNodeContents(ed.el);r.collapse(false);}
var u=snap(r.startContainer,r.startOffset),w=snap(r.endContainer,r.endOffset);
r=document.createRange();r.setStart(u[0],u[1]);r.setEnd(w[0],w[1]);
var b=document.createRange(),a=document.createRange();
b.selectNodeContents(ed.el);b.setEnd(r.startContainer,r.startOffset);
a.selectNodeContents(ed.el);a.setStart(r.endContainer,r.endOffset);
var p=b.toString().slice(-1),n=a.toString().charAt(0),P=/^[.,;:!?)\\]]/;
if(p&&!/\\s/.test(p)&&!/^\\s/.test(t)&&!P.test(t))t=' '+t;
if(n&&!/\\s/.test(n)&&!/\\s$/.test(t)&&!P.test(n))t+=' ';
r.deleteContents();
var x=document.createTextNode(t);r.insertNode(x);
var c=document.createRange();c.setStartAfter(x);c.collapse(true);s.removeAllRanges();s.addRange(c);
draw();
}
function caret(el){
var s=getSelection(),n=s.anchorNode,o=s.anchorOffset,t=tn(el),i=t.indexOf(n);
if(!s.rangeCount||!s.isCollapsed||!el.contains(n))return null;
if(i>=0)return{index:i,offset:o};
var r=document.createRange();r.setStart(n,o);r.collapse(true);
for(i=0;i<t.length;i++)if(r.comparePoint(t[i],0)>=0)return{index:i,offset:0};
return null;
}
function atEnd(el){
var s=getSelection();
if(!s.rangeCount||!s.isCollapsed||!el.contains(s.anchorNode))return false;
var r=document.createRange();r.setStart(s.anchorNode,s.anchorOffset);r.setEnd(el,el.childNodes.length);
return !/\\S/.test(r.toString());
}
function finish(commit,insert,brk,paste,move){
var s=ed;if(!s)return;ed=null;mark();
if(s.attr===null)s.el.removeAttribute('contenteditable');else s.el.setAttribute('contenteditable',s.attr);
if(!commit){s.el.innerHTML=s.html;draw();post({type:'cancel',id:s.id});post({type:'editing',active:false});return;}
pend=s;
var k=s.el.children;if(!s.el.textContent&&k.length===1&&k[0].localName==='br'&&s.html.indexOf('<br')<0)k[0].remove();
s.el.normalize();
var cr=brk&&!insert?caret(s.el):null;
var shape='',texts=[];
(function w(n){for(var c=n.firstChild;c;c=c.nextSibling){if(c.nodeType===3){shape+='T';texts.push(c.nodeValue);}else if(c.nodeType===1){shape+='<'+c.localName+'>';w(c);shape+='</>';}}})(s.el);
if(insert||cr||move)hold();
post({type:'edit',id:s.id,shape:shape,texts:texts,insert:!!insert,caret:cr,paste:paste?{html:paste.html,text:paste.text}:null,pasteMode:paste?paste.mode:null,move:move||null});
post({type:'editing',active:false});
}
function structured(h,t){
if(/\\S/.test(h)){
var d=new DOMParser().parseFromString(h,'text/html');
if(d.querySelector('ul,ol,table,h1,h2,h3,h4,h5,h6,blockquote,pre')||d.querySelectorAll('p,div,li,tr').length>1)return true;
var seen=false,gap=false,found=false;
(function w(n){for(var c=n.firstChild;c&&!found;c=c.nextSibling){if(c.nodeType===3){if(/\\S/.test(c.nodeValue)){if(gap)found=true;else seen=true;}}else if(c.nodeType===1){if(c.localName==='br'){if(seen)gap=true;}else w(c);}}})(d.body);
return found;
}
return /[\\r\\n]/.test(t.trim());
}
function pasteMode(el){
if(!/\\S/.test(el.textContent))return'replace';
var s=getSelection();
if(s.rangeCount&&!s.isCollapsed&&el.contains(s.anchorNode)&&el.contains(s.focusNode)&&s.toString().replace(/\\s+/g,'')===el.textContent.replace(/\\s+/g,''))return'replace';
return'after';
}
function typing(){var a=document.activeElement;return !!a&&(a.isContentEditable||/^(input|textarea|select)$/.test(a.localName));}
function hl(){var s=getSelection();return !ed&&!!s&&!s.isCollapsed&&/\\S/.test(s.toString());}
function grab(e){
var dt=e.clipboardData||e.dataTransfer;if(!dt||(!ed&&(e.type!=='paste'||!sel||typing())))return;
var h=dt.getData('text/html')||'',t=dt.getData('text/plain')||'';
if(ed?!structured(h,t):!h&&!t)return;
e.preventDefault();
var big=function(v){return new TextEncoder().encode(v).length>${500 * 1024};};
if(big(h)||big(t)){h='';t='';}
if(!ed){post({type:'paste',id:sel.getAttribute(A),html:h,text:t});return;}
finish(true,false,false,{html:h,text:t,mode:pasteMode(ed.el)});
}
addEventListener('paste',grab,true);
addEventListener('copy',function(e){
var r=want&&want.isConnected&&D!==null?R[want.getAttribute(A)]:null;
if(ed||hl()||!Array.isArray(r)||typing()||!e.clipboardData)return;
e.preventDefault();
var ok=true;
try{
var c=want.cloneNode(true);
Array.prototype.forEach.call(c.querySelectorAll('script,style,carapa-visual-overlay'),function(n){n.remove();});
e.clipboardData.setData('text/html',D.slice(r[0],r[1]));
e.clipboardData.setData('text/plain',c.textContent);
}catch(x){ok=false;}
post({type:'copy',id:want.getAttribute(A),ok:ok});
},true);
addEventListener('dragstart',function(e){
own=!!ed&&ed.el.contains(e.target);drag=null;
if(!ed&&dg&&e.target===dg.el&&e.dataTransfer){drag={el:dg.el,target:null};e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('application/x-carapa-move','1');}
},true);
addEventListener('dragover',function(e){
if(!drag)return;
drag.target=drop(drag.el,owner(e.target));
if(drag.target){e.preventDefault();e.dataTransfer.dropEffect='move';}
draw();
},true);
addEventListener('dragleave',function(e){if(drag&&!e.relatedTarget){drag.target=null;draw();}},true);
addEventListener('dragend',function(){own=false;drag=null;draw();},true);
addEventListener('drop',function(e){
if(drag){
var m=drag.el,t=drop(m,owner(e.target));
e.preventDefault();drag=null;draw();
if(t)post({type:'move',id:m.getAttribute(A),target:t.getAttribute(A)});
return;
}
if(own){own=false;return;}grab(e);
},true);
addEventListener('dblclick',function(e){var t=owner(e.target);if(t)begin(t);},true);
addEventListener('focusout',function(e){if(ed&&e.target===ed.el)finish(true);},true);
addEventListener('input',draw,true);
function choose(t){want=t;post({type:'select',id:t?t.getAttribute(A):null});}
function okk(x){return x.localName!=='html'&&x.localName!=='body'&&!x.closest('head');}
function par(x){for(var p=x.parentElement;p;p=p.parentElement)if(p.hasAttribute(A))return okk(p)?p:null;return null;}
function kids(p){return Array.prototype.filter.call(document.querySelectorAll('['+A+']'),function(y){return okk(y)&&par(y)===p;});}
function walk(x,d){for(;x;x=par(x)){var l=kids(par(x)),i=l.indexOf(x);if(i>=0&&l[i+d])return l[i+d];}return null;}
function cells(r){return Array.prototype.filter.call(r.cells,function(y){return y.hasAttribute(A);});}
function cell(x,k){
var r=x.closest('tr');if(!r)return null;
var c=cells(r),i=c.indexOf(x);
if(k==='ArrowLeft'||k==='ArrowRight')return c[i+(k==='ArrowLeft'?-1:1)]||null;
var t=r.closest('table'),o=t&&t.rows[Array.prototype.indexOf.call(t.rows,r)+(k==='ArrowUp'?-1:1)];
if(!o)return null;
c=cells(o);return c[Math.min(i,c.length-1)]||null;
}
function go(x,k,alt){
if(x.closest('head'))return null;
if(alt||k==='ArrowRight'&&x.localName!=='td'&&x.localName!=='th')return kids(okk(x)?x:null)[0]||null;
if(x.localName==='td'||x.localName==='th')return cell(x,k);
if(k==='ArrowLeft')return okk(x)?par(x):null;
return walk(x,k==='ArrowUp'?-1:1);
}
var ms=null,mso=null;
addEventListener('mousedown',function(e){ms=hl()?getSelection().toString():null;mso=owner(e.target);},true);
addEventListener('click',function(e){e.preventDefault();var t=owner(e.target),b=hl()&&getSelection().toString()!==ms;choose(e.detail>=2?(mso===t?t:null):b?null:t);},true);
addEventListener('mouseover',function(e){hov=owner(e.target);draw();},true);
document.documentElement.addEventListener('mouseleave',function(){hov=null;draw();});
addEventListener('keydown',function(e){
if(e.key==='Escape')e.preventDefault();
if(ed){
if(e.isComposing)return;
if(e.key==='Enter'){e.preventDefault();var cell=ed.el.localName==='td'||ed.el.localName==='th',mod=e.ctrlKey||e.metaKey||e.altKey;if(cell){finish(true,!e.shiftKey&&!mod,e.shiftKey&&!mod);}else{var item=ITEM.indexOf(ed.el.localName)>=0&&!e.shiftKey&&!mod;var end=item&&atEnd(ed.el);finish(true,end,item&&!end);}}
else if(e.key==='Escape')finish(false);
else if(e.key==='Tab'&&ed.el.localName==='li'&&!e.ctrlKey&&!e.metaKey&&!e.altKey){e.preventDefault();finish(true,false,false,null,e.shiftKey?'outdent':'indent');}
return;
}
if(wait&&e.key==='Enter'){e.preventDefault();post({type:'again'});return;}
var k=e.key.toLowerCase();
if((e.ctrlKey||e.metaKey)&&(k==='z'||k==='y'||k==='s')){e.preventDefault();post({type:'command',name:k==='s'?'save':k==='y'||e.shiftKey?'redo':'undo'});return;}
var ch=e.key.length===1&&!e.isComposing;
if(!wait&&!e.metaKey&&e.ctrlKey===e.altKey&&(ch||e.key==='Dead'||e.key==='Process'||e.isComposing)&&want&&want.isConnected&&editable(want)&&!typing()){
if(ch)e.preventDefault();
begin(want,'end');
if(ed&&ch){if(!document.execCommand('insertText',false,e.key)){var tx=document.createTextNode(e.key);ed.el.appendChild(tx);var cr=document.createRange();cr.setStartAfter(tx);cr.collapse(true);getSelection().removeAllRanges();getSelection().addRange(cr);}draw();}
return;
}
if(e.key==='Escape'&&want){choose(null);return;}
if(!sel)return;
if(e.key==='Enter'){e.preventDefault();begin(sel);}
else if((e.key==='Delete'||e.key==='Backspace')&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&!typing()){e.preventDefault();post({type:'command',name:'delete'});}
else if(e.key==='Tab'&&sel.localName==='li'&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&!typing()){e.preventDefault();post({type:'command',name:e.shiftKey?'outdent':'indent'});}
else if(e.key==='ArrowUp'&&e.altKey){e.preventDefault();var p=owner(sel.parentElement);if(p)choose(p);}
else if(/^Arrow(Up|Down|Left|Right)$/.test(e.key)&&(!e.altKey||e.key==='ArrowDown')&&!e.ctrlKey&&!e.metaKey&&!e.shiftKey&&want&&want.isConnected&&!typing()){e.preventDefault();var g=go(want,e.key,e.altKey);if(g){choose(g);g.scrollIntoView({block:'nearest'});}}
},true);
addEventListener('message',function(e){
var d=e.data;if(e.source!==parent||!d)return;
if(d.type==='revert'){wait=false;if(pend){pend.el.innerHTML=pend.html;pend=null;draw();}return;}
if(d.type==='release'){wait=false;return;}
if(d.type==='startEdit'){if(typeof d.id==='string'&&/^\\d+$/.test(d.id))begin(document.querySelector('['+A+'="'+d.id+'"]'),typeof d.text==='number'?d.text:'end');return;}
if(d.type==='insertText'){if(typeof d.text==='string'&&d.text.length>0&&d.text.length<=2000)dictate(d.text);return;}
if(d.type==='source'){if(typeof d.html==='string'&&d.ranges&&typeof d.ranges==='object'){D=d.html;R=d.ranges;}return;}
if(d.type!=='highlight')return;
sel=typeof d.id==='string'&&/^\\d+$/.test(d.id)?document.querySelector('['+A+'="'+d.id+'"]'):null;want=sel;if(d.reveal===true&&sel)sel.scrollIntoView({block:'nearest',inline:'nearest'});draw();
});
addEventListener('submit',function(e){e.preventDefault();},true);
addEventListener('resize',draw);
addEventListener('scroll',draw,{passive:true});
if(typeof ResizeObserver==='function')new ResizeObserver(draw).observe(document.documentElement);
addEventListener('load',function(){
scrollTo(S.x,S.y);
var queued=false;
addEventListener('scroll',function(){if(queued)return;queued=true;requestAnimationFrame(function(){queued=false;post({type:'scroll',x:scrollX,y:scrollY});});},{passive:true});
post({type:'ready'});
});
})();`;
}

function randomNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

const SHADOW_ROOT_ATTRIBUTES = [
  'shadowrootmode',
  'shadowroot',
  'shadowrootdelegatesfocus',
  'shadowrootclonable',
  'shadowrootserializable',
];

/**
 * One pass over the file's HTML: parse it with DOMParser (an inert document:
 * nothing runs, nothing loads, and it is never attached to the page), drop
 * everything that could run, navigate or weaken the policy, then add the
 * board's policy and bridge and serialize.
 *
 * - `<script>` and `<noscript>` go. The policy blocks file scripts anyway;
 *   `<noscript>` is parsed as markup here but as raw text in the scripted
 *   frame, so its content could turn into other elements after the round trip.
 * - `<meta http-equiv>` refresh goes (no navigation), and so does any
 *   Content-Security-Policy meta of the file: all applicable policies are
 *   enforced together, so a file policy could block the bridge.
 * - Declarative shadow roots are switched off, so links stay reachable by the
 *   bridge's click guard.
 * - On the first pass (`map` given) every element that has a start tag in the
 *   source gets its id, so the bridge can report a clicked element without
 *   knowing any offsets. The ids exist in this copy only.
 * - The policy meta is the first node of `<head>`, ahead of all file content.
 *   `script-src 'nonce-…'` blocks inline handlers and `javascript:` URLs too;
 *   only the bridge carries the per-render nonce.
 */
function renderPass(
  html: string,
  nonce: string,
  script: string,
  map?: HtmlSourceMap,
): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  if (map) {
    annotateSourceIds(doc, map);
    // An empty paragraph, list item or cell has no height to double-click:
    // give it one in this rendered copy only.
    for (const el of Array.from(
      doc.querySelectorAll(`[${SOURCE_ID_ATTRIBUTE}]`),
    )) {
      if (ITEM_TAGS.has(el.localName) && !el.firstChild)
        (el as HTMLElement).style.minHeight = '1.2em';
    }
  }
  for (const el of Array.from(doc.querySelectorAll('script, noscript')))
    el.remove();
  for (const meta of Array.from(doc.querySelectorAll('meta[http-equiv]'))) {
    const kind = meta.getAttribute('http-equiv')?.trim().toLowerCase();
    if (kind === 'refresh' || kind === 'content-security-policy') meta.remove();
  }
  for (const template of Array.from(doc.querySelectorAll('template'))) {
    for (const name of SHADOW_ROOT_ATTRIBUTES) template.removeAttribute(name);
  }
  const policy = doc.createElement('meta');
  policy.setAttribute('http-equiv', 'Content-Security-Policy');
  policy.setAttribute('content', `script-src 'nonce-${nonce}'`);
  doc.head.prepend(policy);
  const bridge = doc.createElement('script');
  bridge.setAttribute('nonce', nonce);
  bridge.textContent = script;
  doc.body.append(bridge);
  const doctype = doc.doctype
    ? new XMLSerializer().serializeToString(doc.doctype)
    : '';
  return doctype + doc.documentElement.outerHTML;
}

const renderFallback = () =>
  `<p>${i18next.t('chat-parts:htmlVisual.cannotShow')}</p>`;

/**
 * Repeats {@link renderPass} until a pass leaves the output unchanged: the
 * frame re-parses the serialization with scripting enabled, which can differ
 * from this parse for crafted markup, so only a fixed point is what the frame
 * parses as sanitized. `null` when no fixed point is reached in a few passes.
 */
function renderStable(
  html: string,
  nonce: string,
  script: string,
  map?: HtmlSourceMap,
): string | null {
  let out = renderPass(html, nonce, script, map);
  for (let pass = 0; pass < 3; pass++) {
    const next = renderPass(out, nonce, script);
    if (next === out) return out;
    out = next;
  }
  return null;
}

/**
 * Builds the document shown in a Visual frame: a rendered copy of the file
 * (see {@link renderPass}); the draft itself is never modified. If no fixed
 * point is reached (see {@link renderStable}) the file is not shown.
 */
function buildVisualDocument(
  html: string,
  scroll: VisualScroll,
  map: HtmlSourceMap,
  opening: boolean,
): string {
  const nonce = randomNonce();
  return (
    renderStable(html, nonce, bridgeScript(scroll, opening), map) ??
    renderPass(renderFallback(), nonce, bridgeScript(scroll, false))
  );
}

/** Message the print frame posts to the board once its print dialog closed. */
export const PRINT_DONE_MESSAGE = 'carapa-html-print-done';

const PRINT_SCRIPT = `addEventListener('afterprint',function(){parent.postMessage(${JSON.stringify(PRINT_DONE_MESSAGE)},'*');});addEventListener('load',function(){print();});`;

/**
 * Builds the document of the hidden print frame: the same script-free copy as
 * the Visual frame (see {@link renderPass}) with the nonce script that opens
 * the print dialog instead of the editing bridge. `null` when the file cannot
 * be rendered safely (no fixed point).
 */
export function buildPrintDocument(html: string): string | null {
  return renderStable(html, randomNonce(), PRINT_SCRIPT);
}

function isCaret(value: unknown): value is TextCaret {
  if (typeof value !== 'object' || value === null) return false;
  const { index, offset } = value as Record<string, unknown>;
  return (
    typeof index === 'number' &&
    typeof offset === 'number' &&
    Number.isInteger(index) &&
    Number.isInteger(offset) &&
    index >= 0 &&
    offset >= 0
  );
}

/** `null`: no paste; `undefined`: not the exact paste shape. */
function parsePaste(
  paste: unknown,
  mode: unknown,
): VisualPaste | null | undefined {
  if (paste == null && mode == null) return null;
  if (typeof paste !== 'object' || paste === null) return undefined;
  const { html, text } = paste as Record<string, unknown>;
  return typeof html === 'string' &&
    typeof text === 'string' &&
    (mode === 'after' || mode === 'replace')
    ? { html, text, mode }
    : undefined;
}

function parseBridgeMessage(data: unknown): BridgeMessage | null {
  if (typeof data !== 'object' || data === null) return null;
  const message = data as Record<string, unknown>;
  if (message.source !== BRIDGE_SOURCE) return null;
  if (message.type === 'ready') return { type: 'ready' };
  if (
    message.type === 'scroll' &&
    typeof message.x === 'number' &&
    typeof message.y === 'number' &&
    Number.isFinite(message.x) &&
    Number.isFinite(message.y)
  )
    return { type: 'scroll', x: message.x, y: message.y };
  if (message.type === 'again') return { type: 'again' };
  if (message.type === 'noTarget') return { type: 'noTarget' };
  if (message.type === 'editing' && typeof message.active === 'boolean')
    return { type: 'editing', active: message.active };
  if (message.type === 'select') {
    if (message.id === null) return { type: 'select', id: null };
    if (typeof message.id === 'string' && /^\d{1,9}$/.test(message.id))
      return { type: 'select', id: message.id };
  }
  if (
    message.type === 'paste' &&
    typeof message.id === 'string' &&
    /^\d{1,9}$/.test(message.id) &&
    typeof message.html === 'string' &&
    typeof message.text === 'string'
  )
    return {
      type: 'paste',
      id: message.id,
      html: message.html,
      text: message.text,
    };
  if (
    message.type === 'copy' &&
    typeof message.id === 'string' &&
    /^\d{1,9}$/.test(message.id) &&
    typeof message.ok === 'boolean'
  )
    return { type: 'copy', id: message.id, ok: message.ok };
  const paste =
    message.type === 'edit'
      ? parsePaste(message.paste, message.pasteMode)
      : null;
  if (
    message.type === 'edit' &&
    paste !== undefined &&
    typeof message.id === 'string' &&
    /^\d{1,9}$/.test(message.id) &&
    typeof message.shape === 'string' &&
    Array.isArray(message.texts) &&
    message.texts.every((text) => typeof text === 'string') &&
    typeof message.insert === 'boolean' &&
    (message.caret === null || isCaret(message.caret)) &&
    (message.move === null ||
      message.move === 'indent' ||
      message.move === 'outdent')
  )
    return {
      type: 'edit',
      id: message.id,
      shape: message.shape,
      texts: message.texts as string[],
      insert: message.insert,
      caret: message.caret,
      paste,
      move: message.move,
    };
  if (
    message.type === 'move' &&
    typeof message.id === 'string' &&
    /^\d{1,9}$/.test(message.id) &&
    typeof message.target === 'string' &&
    /^\d{1,9}$/.test(message.target)
  )
    return { type: 'move', id: message.id, target: message.target };
  if (
    message.type === 'cancel' &&
    typeof message.id === 'string' &&
    /^\d{1,9}$/.test(message.id)
  )
    return { type: 'cancel', id: message.id };
  if (
    message.type === 'command' &&
    (message.name === 'undo' ||
      message.name === 'redo' ||
      message.name === 'save' ||
      message.name === 'delete' ||
      message.name === 'indent' ||
      message.name === 'outdent')
  )
    return { type: 'command', name: message.name };
  return null;
}

/**
 * Renders the current draft of an HTML file in a sandboxed frame. Isolation
 * matches the Preview frame: `sandbox` is exactly `allow-scripts` (no
 * `allow-same-origin`), the document goes in through `srcDoc` and the file's
 * HTML never enters the parent DOM. Scripts of the file are blocked by the
 * policy added in {@link buildVisualDocument}. Messages are accepted only from
 * this frame's window and only in the bridge's known shapes. A selection
 * message carries just an element id, which is resolved against `map` (built
 * from the same draft); an unknown id is ignored. An `edit` message carries
 * the text of one element, which `onEdit` writes to the draft (or refuses,
 * which sends the frame back to its previous content); `openId` asks the
 * frame, once the current document is ready, to open that element for text
 * editing. The frame sends data only: all markup comes from the parent.
 */
export function HtmlVisualFrame({
  html,
  map,
  selectedId,
  revealId,
  onRevealed,
  onSelect,
  onEdit,
  onCancel,
  onPaste,
  onCopy,
  onAgain,
  openId,
  openText,
  onOpened,
  onCommand,
  onMove,
  onEditing,
  onNoTarget,
  insertRef,
  label,
  scrollRef,
}: {
  html: string;
  /** Source map of `html`; its ids are the ones the rendered copy carries. */
  map: HtmlSourceMap;
  /** Element to outline, by id in `map`. */
  selectedId: string | null;
  /** Selected element to scroll into view when it is outside the frame. */
  revealId: string | null;
  onRevealed: () => void;
  onSelect: (element: SourceElement | null) => void;
  /** Returns whether the edit was written to the draft, or `'reopen'` when an
   *  element was also added or a break written (and `openId` will follow).
   *  `insert`: Enter was pressed with the caret at the end of the text;
   *  `caret`: Enter with the caret elsewhere in it; `paste`: a structured
   *  paste ended the edit; `move`: Tab or Shift+Tab asked to indent or
   *  outdent the item. */
  onEdit: (
    element: SourceElement,
    shape: string,
    texts: readonly string[],
    insert: boolean,
    caret: TextCaret | null,
    paste: VisualPaste | null,
    move: VisualMove | null,
  ) => boolean | 'reopen';
  /** An edit ended with Escape: the element is as it was. */
  onCancel: (element: SourceElement) => void;
  /** A paste with `element` selected and no edit open: the clipboard strings. */
  onPaste: (element: SourceElement, html: string, text: string) => void;
  /** The selected `element` was copied to the clipboard by the frame (`ok`),
   *  or the write failed. */
  onCopy: (element: SourceElement, ok: boolean) => void;
  /** Enter was pressed while the new element was not open yet. */
  onAgain: () => void;
  /** Element to open for text editing as soon as the document is ready. */
  openId: string | null;
  /** Index of the text node of `openId` that gets the caret; else the end. */
  openText: number | null;
  /** Called once `openId` has been sent. */
  onOpened: () => void;
  onCommand: (name: VisualCommand) => void;
  /** The selected `element` was dropped after `target`. */
  onMove: (element: SourceElement, target: SourceElement) => void;
  /** Whether a text edit is open in the frame; false again when the frame
   *  re-renders, which ends any edit. */
  onEditing: (active: boolean) => void;
  /** Dictated text could not be inserted: no text element is selected. */
  onNoTarget: () => void;
  /** Set to a function that dictates a phrase into the frame (data only: the
   *  frame inserts it as text at the caret); a phrase sent while no document
   *  is ready is queued and inserted once it is. Null while no frame is
   *  mounted. */
  insertRef: MutableRefObject<((text: string) => void) | null>;
  label: string;
  /** Last reported scroll; owned by the caller so it outlives this frame. */
  scrollRef: RefObject<VisualScroll>;
}) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  // Whether an edit is about to be opened in the document built now; read
  // once per build (the request is consumed after it, which must not rebuild).
  const openingRef = useRef(false);
  openingRef.current = openId !== null;
  const srcDoc = useMemo(
    () => buildVisualDocument(html, scrollRef.current, map, openingRef.current),
    [html, map, scrollRef],
  );
  const [readyDoc, setReadyDoc] = useState<string | null>(null);
  // Ids of an earlier document are meaningless in this one: a click is
  // accepted only once the current document has reported `ready`.
  const readyRef = useRef<string | null>(null);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frameRef.current?.contentWindow) return;
      const message = parseBridgeMessage(event.data);
      if (!message) return;
      if (message.type === 'ready') {
        readyRef.current = srcDoc;
        setReadyDoc(srcDoc);
      } else if (message.type === 'scroll')
        scrollRef.current = { x: message.x, y: message.y };
      else if (message.type === 'editing') onEditing(message.active);
      // Sent while a document is being replaced: not tied to `ready`; the
      // parent checks it against its own state.
      else if (message.type === 'again') onAgain();
      else if (readyRef.current !== srcDoc) return;
      else if (message.type === 'noTarget') onNoTarget();
      else if (message.type === 'command') onCommand(message.name);
      else if (message.type === 'edit') {
        const element = map.byId.get(message.id);
        const written =
          element &&
          onEdit(
            element,
            message.shape,
            message.texts,
            message.insert,
            message.caret,
            message.paste,
            message.move,
          );
        const frame = frameRef.current?.contentWindow;
        if (!written) frame?.postMessage({ type: 'revert' }, '*');
        else if (
          (message.insert || message.caret || message.move) &&
          written !== 'reopen'
        )
          frame?.postMessage({ type: 'release' }, '*');
      } else if (message.type === 'move') {
        const element = map.byId.get(message.id);
        const target = map.byId.get(message.target);
        if (element && target) onMove(element, target);
      } else if (message.type === 'paste') {
        const element = map.byId.get(message.id);
        if (element) onPaste(element, message.html, message.text);
      } else if (message.type === 'copy') {
        const element = map.byId.get(message.id);
        if (element) onCopy(element, message.ok);
      } else if (message.type === 'cancel') {
        const element = map.byId.get(message.id);
        if (element) onCancel(element);
      } else if (message.id === null) onSelect(null);
      else {
        const element = map.byId.get(message.id);
        if (element) onSelect(element);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [
    map,
    onAgain,
    onCancel,
    onCommand,
    onCopy,
    onEdit,
    onEditing,
    onMove,
    onNoTarget,
    onPaste,
    onSelect,
    scrollRef,
    srcDoc,
  ]);
  useEffect(() => () => onEditing(false), [onEditing, srcDoc]);

  const ready = readyDoc === srcDoc;
  // Dictated phrases that arrive while no document is ready (right after a
  // commit rebuilt the frame, before it posts `ready`) wait here and are sent
  // once it is; the queue is not cleared when the frame is replaced again
  // before that, so it carries over to the next document.
  const dictationQueueRef = useRef<string[]>([]);
  const readyNowRef = useRef(false);
  readyNowRef.current = ready;
  useEffect(() => {
    if (!ready) return;
    const reveal = revealId !== null && revealId === selectedId;
    frameRef.current?.contentWindow?.postMessage(
      { type: 'highlight', id: selectedId, reveal },
      '*',
    );
    if (reveal) onRevealed();
  }, [onRevealed, ready, revealId, selectedId]);
  // What a copy of the selection puts on the clipboard comes from this draft.
  useEffect(() => {
    if (ready)
      frameRef.current?.contentWindow?.postMessage(
        { type: 'source', html, ranges: outerRanges(html, map) },
        '*',
      );
  }, [html, map, ready]);
  // After the highlight, so the element is selected when its edit opens, and
  // before the dictation flush below, so a queued phrase is inserted at the
  // caret this edit reopens at, not at the end of the element.
  useEffect(() => {
    if (!ready || !openId) return;
    frameRef.current?.focus();
    frameRef.current?.contentWindow?.postMessage(
      { type: 'startEdit', id: openId, text: openText },
      '*',
    );
    onOpened();
  }, [onOpened, openId, openText, ready]);
  useEffect(() => {
    const send = (text: string) => {
      if (!readyNowRef.current) {
        dictationQueueRef.current.push(text);
        return;
      }
      const frame = frameRef.current;
      // The caret goes to the frame, so the next key is typed there, unless a
      // form field of the page (the attribute form) has it; a frame that has
      // it already keeps its own caret.
      const active = document.activeElement;
      if (active !== frame && !active?.matches('input, textarea, select'))
        frame?.focus();
      frame?.contentWindow?.postMessage({ type: 'insertText', text }, '*');
    };
    insertRef.current = send;
    // Flushed after the startEdit above: a phrase dictated during the reload
    // then lands at the caret the reopened edit was asked to restore.
    if (ready) {
      const queued = dictationQueueRef.current;
      dictationQueueRef.current = [];
      for (const text of queued) send(text);
    }
    return () => {
      if (insertRef.current === send) insertRef.current = null;
    };
  }, [insertRef, ready]);

  return (
    <iframe
      ref={frameRef}
      data-ui="html-visual-frame"
      data-ready={ready}
      srcDoc={srcDoc}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      title={label}
      // bg-white stays in both themes, like the Preview frame.
      className="h-full w-full border-0 bg-white"
    />
  );
}

/** Attributes the toolbar edits, by selected tag. */
const ATTRIBUTE_FORMS = {
  a: [{ name: 'href', labelKey: 'htmlVisual.url' }],
  img: [
    { name: 'src', labelKey: 'htmlVisual.imageSource' },
    { name: 'alt', labelKey: 'htmlVisual.altText' },
  ],
} as const;

/**
 * Toolbar of Visual mode: the selected `<tag>` with its source lines, the
 * chain of its mapped ancestors (clicking one selects it), the link / image
 * attribute form, Delete and Undo / Redo.
 */
export function HtmlVisualSelectionBar({
  map,
  selected,
  onSelect,
  onSetAttributes,
  onDelete,
  onUndo,
  onRedo,
  canUndo,
  canRedo,
}: {
  map: HtmlSourceMap;
  selected: SourceElement | null;
  onSelect: (element: SourceElement) => void;
  onSetAttributes: (
    element: SourceElement,
    values: Array<[name: string, value: string]>,
  ) => void;
  onDelete: (element: SourceElement) => void;
  onUndo: () => void;
  onRedo: () => void;
  canUndo: boolean;
  canRedo: boolean;
}) {
  const { t } = useTranslation(['chat-parts', 'common']);
  const fields =
    selected && selected.tag in ATTRIBUTE_FORMS
      ? ATTRIBUTE_FORMS[selected.tag as keyof typeof ATTRIBUTE_FORMS]
      : null;
  const [form, setForm] = useState<Record<string, string> | null>(null);
  // A form belongs to the element it was opened for.
  useEffect(() => setForm(null), [selected?.key]);
  return (
    <div
      className="flex min-w-0 flex-wrap items-center gap-2 border-b px-2 py-1 text-[11px]"
      data-ui="html-visual-toolbar"
    >
      <span
        className="shrink-0 font-mono text-muted-foreground"
        data-ui="html-visual-selection"
      >
        {selected ? `<${selected.tag}> ${formatLineRange(selected)}` : ''}
      </span>
      <nav
        aria-label={t('htmlVisual.path')}
        className="min-w-32 flex-1"
        data-ui="html-visual-breadcrumb"
      >
        <ol className="flex flex-wrap items-center gap-0.5">
          {selected &&
            sourceChain(map, selected).map((element) => (
              <li
                key={element.id}
                className="flex items-center [&:not(:first-child)]:before:px-0.5 [&:not(:first-child)]:before:content-['›']"
              >
                <Button
                  type="button"
                  size="xs"
                  variant={element.id === selected.id ? 'secondary' : 'ghost'}
                  aria-current={element.id === selected.id}
                  onClick={() => onSelect(element)}
                >
                  {element.tag}
                </Button>
              </li>
            ))}
        </ol>
      </nav>
      {fields && selected && (
        <Button
          type="button"
          size="xs"
          variant="ghost"
          onClick={() =>
            setForm(
              Object.fromEntries(
                fields.map(({ name }) => [
                  name,
                  selected.attrs.get(name)?.value ?? '',
                ]),
              ),
            )
          }
          data-ui="html-visual-edit-attributes"
        >
          {selected.tag === 'a'
            ? t('htmlVisual.editLink')
            : t('htmlVisual.editImage')}
        </Button>
      )}
      <ToolbarIconButton
        size="icon-xs"
        label={t('htmlVisual.deleteElement')}
        disabled={!selected || !canDeleteElement(selected)}
        onClick={() => selected && onDelete(selected)}
        data-ui="html-visual-delete"
      >
        <Trash2 className="size-3" />
      </ToolbarIconButton>
      <ToolbarIconButton
        size="icon-xs"
        label={t('htmlVisual.undo')}
        tooltip={t('htmlVisual.undoTooltip')}
        disabled={!canUndo}
        onClick={onUndo}
        data-ui="html-visual-undo"
      >
        <Undo2 className="size-3" />
      </ToolbarIconButton>
      <ToolbarIconButton
        size="icon-xs"
        label={t('htmlVisual.redo')}
        tooltip={t('htmlVisual.redoTooltip')}
        disabled={!canRedo}
        onClick={onRedo}
        data-ui="html-visual-redo"
      >
        <Redo2 className="size-3" />
      </ToolbarIconButton>
      {fields && selected && form && (
        <form
          className="flex basis-full flex-wrap items-center gap-2"
          data-ui="html-visual-attribute-form"
          onSubmit={(event) => {
            event.preventDefault();
            onSetAttributes(
              selected,
              fields.map(({ name }) => [name, form[name] ?? '']),
            );
            setForm(null);
          }}
        >
          {fields.map(({ name, labelKey }) => (
            <Input
              key={name}
              compact
              className="min-w-40 flex-1"
              aria-label={t(labelKey)}
              placeholder={t(labelKey)}
              value={form[name] ?? ''}
              onChange={(event) =>
                setForm({ ...form, [name]: event.target.value })
              }
              data-ui={`html-visual-attribute-${name}`}
            />
          ))}
          <Button type="submit" size="xs" variant="secondary">
            {t('htmlVisual.apply')}
          </Button>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={() => setForm(null)}
          >
            {t('common:cancel')}
          </Button>
        </form>
      )}
    </div>
  );
}
