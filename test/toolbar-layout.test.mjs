import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

test('a split or resized pane clears only the part of the right-side buttons inside its bounds', () => {
  const world = vm.createContext({});
  vm.runInContext(fs.readFileSync(new URL('../addon/src/60-overlay.js', import.meta.url), 'utf8'), world);
  const win = { bounds: { x: 0, y: 0, width: 1912, height: 1042 } };
  const pane = { x: 960, y: 0, width: 952, height: 1042 };
  const web = { window: win, bounds: {}, convertRectToView: () => pane };
  const updates = [];
  world.INK_UI = { web, macCapsule: true };
  const ctx = { host: { frame: pane } };
  world.inkCall = (key, value) => { assert.equal(key, 'toolbarInsets'); updates.push({ ...value }); };
  world.inkLayoutPage(ctx);
  pane.width -= 32;
  world.inkLayoutPage(ctx); // only the horizontal clearance changes
  pane.x = 0;
  world.inkLayoutPage(ctx); // the whole right-side control is outside this pane
  world.inkLayoutPage(ctx);
  assert.deepEqual(updates, [74, 42, 8].map(right => ({ top: 120, bottom: 112, right })));
});

test('paged PDF input follows its scroll frame below native controls across resize, recycling and layout switches', () => {
  const insertions = [];
  function container(name, frame) {
    return {name, frame, subviews:[], insertSubviewAboveSubview(view, below) {
      if (view.superview) view.superview.subviews = view.superview.subviews.filter(v => v !== view);
      const index = this.subviews.indexOf(below);
      assert.ok(index >= 0, 'anchor must belong to the new parent');
      this.subviews.splice(index + 1, 0, view);
      view.superview = this;
      insertions.push(view);
    }};
  }
  const win = container('window', {x:0,y:0,width:1000,height:1000});
  const host = container('book', {x:200,y:30,width:700,height:920});
  win.subviews = [host];
  host.superview = win;
  win.bounds = win.frame;
  win.isKeyWindow = true;
  const scroll = {name:'scroll', frame:{x:15,y:36,width:660,height:830}, superview:host};
  const tools = {name:'stock layer strip', superview:host};
  const root = {name:'ink vectors', superview:host, userInteractionEnabled:false};
  host.subviews = [scroll,tools,root];
  const world = vm.createContext({
    MNInkWebBridge:{new:() => ({})}, UIColor:{clearColor:() => null}, INK_PAGE_HTML:'',
    inkApp:() => ({focusWindow:win,appVersion:'5'}), inkNewId:() => 'web-page',
    Application:{sharedInstance:() => ({osType:2})},
    UIWebView:class {
      constructor(frame) { this.frame = frame; this.window = win; }
      loadHTMLStringBaseURL() {}
      get bounds() { return {...this.frame,x:0,y:0}; }
      convertRectToView(_r, to) {
        assert.equal(to, win);
        return {...this.frame, x:this.frame.x + host.frame.x, y:this.frame.y + host.frame.y};
      }
    }
  });
  for (const file of ['40-render','60-overlay'])
    vm.runInContext(fs.readFileSync(new URL('../addon/src/'+file+'.js', import.meta.url),'utf8'),world);
  const ctx = {kind:'doc',paged:true,md5:'a',host,scroll};
  world.INK_SURF.doc = {md5:'a',root};
  const ui = world.INK_UI = world.inkMountPage({}, {doc:ctx,topicId:'s'}, 'doc'), web = ui.web;
  ui.macCapsule = false;
  ui.inputView = web;
  assert.deepEqual(host.subviews, [scroll,root,web,tools]);
  assert.deepEqual(web.frame, scroll.frame);
  assert.deepEqual({...world.inkNativeViewport(ui)}, {x:215,y:66,width:660,height:830,winWidth:1000,winHeight:1000});
  // Native fallback must reject the part of the stock strip that overlaps paper.
  win.hitTestWithEvent = point => [...host.subviews].reverse()
    .find(v => v === web || (v === tools && point.y < 110));
  function hit(y) { return world.inkNativeHit(ui,{id:1,u:.32,v:y/1000,w:1000,h:1000}).ok; }
  assert.equal(hit(95),false);
  assert.equal(hit(180),true);
  host.subviews = [scroll,tools,root,web];
  world.inkStackPagedViews(ctx,root,null); // vector refresh before the next layout
  assert.deepEqual(host.subviews,[scroll,root,web,tools]);
  insertions.length = 0;
  ctx.scroll.frame = {x:25,y:55,width:600,height:770};
  world.inkLayoutPage(ctx); world.inkLayoutPage(ctx);
  assert.deepEqual(insertions, []);
  assert.deepEqual({...world.inkNativeViewport(ui)}, {x:225,y:85,width:600,height:770,winWidth:1000,winHeight:1000});
  // The reader can swap the scroll and rearrange its controls under a live overlay.
  const replacement = ctx.scroll = {...scroll};
  host.subviews = [root,web,replacement,tools];
  world.inkLayoutPage(ctx);
  assert.deepEqual(host.subviews, [replacement,root,web,tools]);
  insertions.length = 0;
  world.inkLayoutPage(ctx);
  assert.equal(insertions.length, 0);
  ctx.paged = false;
  world.inkLayoutPage(ctx);
  assert.deepEqual(win.subviews,[host,web]);
  assert.deepEqual(web.frame,host.frame);
  ctx.paged = true;
  world.inkLayoutPage(ctx);
  assert.deepEqual(win.subviews,[host]);
  assert.deepEqual(host.subviews,[replacement,root,web,tools]);
  assert.deepEqual(web.frame,replacement.frame);
});
