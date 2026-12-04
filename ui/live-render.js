/* The renderer replaces #app. Restore viewports after all layers have laid out their content. */
let liveRenderTimer;
let liveRenderWaitingForDOM=false;
let scrollingUntil = 0;
let scrollbarPointer = null;
const scrollIdleMs = 180;

function deferLivePaintDuringScroll(event) {
  if (event.target.closest?.('#app')) scrollingUntil = performance.now() + scrollIdleMs;
}
document.addEventListener('wheel', deferLivePaintDuringScroll, {capture: true, passive: true});
document.addEventListener('scroll', deferLivePaintDuringScroll, {capture: true, passive: true});

document.addEventListener('pointerdown', event => {
  const el = event.target;
  if (event.button !== 0 || !el.closest?.('#app')) return;
  const rect = el.getBoundingClientRect();
  const style = getComputedStyle(el);
  const right = rect.right - parseFloat(style.borderRightWidth);
  const bottom = rect.bottom - parseFloat(style.borderBottomWidth);
  const verticalBar = el.scrollHeight > el.clientHeight &&
    event.clientX >= rect.left + el.clientLeft + el.clientWidth && event.clientX < right;
  const horizontalBar = el.scrollWidth > el.clientWidth &&
    event.clientY >= rect.top + el.clientTop + el.clientHeight && event.clientY < bottom;
  if (verticalBar || horizontalBar) scrollbarPointer = event.pointerId;
}, true);

function releaseScrollbar(event) {
  if (event.pointerId === scrollbarPointer) scrollbarPointer = null;
}
document.addEventListener('pointerup', releaseScrollbar, true);
document.addEventListener('pointercancel', releaseScrollbar, true);
document.addEventListener('pointermove', event => {
  if (!event.buttons) releaseScrollbar(event);
}, true);
window.addEventListener('blur', () => { scrollbarPointer = null; });

function hasActiveSelection(container=document.querySelector('#app')) {
  const selection=window.getSelection();
  return !!(selection&&!selection.isCollapsed&&container?.contains(selection.anchorNode));
}
function requestLiveRender() {
  if(document.readyState==='loading'){if(!liveRenderWaitingForDOM){liveRenderWaitingForDOM=true;document.addEventListener('DOMContentLoaded',()=>{liveRenderWaitingForDOM=false;requestLiveRender();},{once:true});}return;}
  if (liveRenderTimer) return;
  function paint() {
    const selecting=hasActiveSelection();
    const remaining = selecting||scrollbarPointer !== null ? scrollIdleMs : scrollingUntil - performance.now();
    if (remaining > 0) {
      liveRenderTimer = setTimeout(paint, remaining);
      return;
    }
    liveRenderTimer = null;
    render();
  }
  liveRenderTimer = setTimeout(paint, 0);
}
