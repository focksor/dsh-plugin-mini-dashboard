import { JSDOM } from 'jsdom'
const dom = new JSDOM('<!doctype html><body><div id=r></div></body></html>', { pretendToBeVisual: true, url:'http://localhost/' })
globalThis.window = dom.window; globalThis.document = dom.window.document
Object.defineProperty(globalThis,'navigator',{value:dom.window.navigator,configurable:true})
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const React=(await import('react')).default
const {createRoot}=await import('react-dom/client'); const {act}=React
const {OverlayRoot}=await import('./.testout/overlay-root.mjs')
const {CONFIG_DEFAULTS}=await import('./src/config.ts')
let value={...CONFIG_DEFAULTS}
const L=new Set(); const sets=[]
const listSnap={ids:['x'],byId:{x:{id:'x'}},current:'x'}
const services={writeErrorBox:{current:null},sessions:{list:{getSnapshot:()=>listSnap,subscribe:()=>()=>{}}},getConfig:()=>value,subscribeConfig:(cb)=>{L.add(cb);return()=>L.delete(cb)},subscribeWriteErrors:()=>()=>{},setConfig:(f,v)=>{sets.push([f,v]);value={...value,[f]:v};for(const l of L)l()},configWritable:true,t:(k)=>'#'+k,interval:()=>()=>{}}
const c=document.createElement('div');document.body.appendChild(c)
const root=createRoot(c)
await act(async()=>root.render(React.createElement(OverlayRoot,{services})))
const head=c.querySelector('.dsh-mdb-drag')
console.log('head?', !!head)
const before=window.getComputedStyle ? 'n/a' : ''
const key=Object.keys(head).find(k=>k.startsWith('__reactFiber$') || k.startsWith('__reactInternal$'))
// 检查原生绑定的 listener 列表 (jsdom 支持 getEventListeners 吗?) 用另一招: 直接调 onClick 层级不可用;
// 改为观察 dispatch mousedown 时是否有 EventListener 执行 —— 给 window 加捕获探针不可见节点内; 
// 直接核实: 给 head 用原生接口模拟我们 effect 所做的同一调用形式:
console.log('dispatch test:')
console.log('after down')
await act(async()=>window.dispatchEvent(new window.MouseEvent('mousemove',{bubbles:true,cancelable:true,clientX:260,clientY:150})))
console.log('after move sets=',JSON.stringify(sets),'style left=',c.querySelector('.dsh-mdb-float').style.left)
process.exit(0)
