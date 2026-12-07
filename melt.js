/* ------------------------------------------------------------------
   MELT: the homepage. A live feedback shader over a slideshow of photos,
   shown behind the sidebar when the JOSEPH KOH name is selected.

   It works like a Feedback TOP loop in TouchDesigner:
   - the photo slowly looms toward you and eases back
   - away from the centre it streaks outward in a radial zoom blur;
     every frame is fed back in, so the streaks build up and linger
   - the centre of the photo stays sharp
   - the zoom centre drifts gently toward the cursor
   - every few seconds (or on click) it melts into the next photo

   To change the photos, edit the list below. The numbers under
   "LOOK" control how strong the effect is.

   Note: browsers block this effect for pages opened straight from disk
   (file://). Then it falls back to a plain slideshow. Online it works.
------------------------------------------------------------------- */
// The homepage photo. Add more paths to this list to make it melt between photos
// (every MELT_HOLD_SECONDS, or on click).
const MELT_IS_PHONE = window.matchMedia("(max-width: 768px)").matches;
const MELT_PHOTOS = ["Images/Homepage Melt/Homepage Melt-1.jpg"];
const MELT_SHOW_COUNTER = false; // the small "01 / 02" label
const MELT_HOLD_SECONDS = 8;   // how long each photo stays
const MELT_SECONDS = 4.5;      // how long the fade between photos takes

// LOOK
const MELT_EDGE_START = 0.3;   // how big the sharp centre is (0 = tiny, 0.6 = most of the screen)
const MELT_FEEDBACK = 0.96;    // how long the streaks linger (0.85 short ... 0.97 very long)
const MELT_STREAK = 0.42;      // how long the radial streaks are
const MELT_SPREAD = 0.0065;    // how fast the streaks stream outward
const MELT_SPEED = 0.35;       // speed of the painterly drift (1 = fast, 0.2 = very slow)
const MELT_LOOM_SECONDS = 26;  // one slow push in and back out
const MELT_LOOM_AMOUNT = 0;    // 0 = no zoom in/out; 1 = the slow push-in
// FRAMING: the photo always fills the screen; this is where its centre sits,
// measured from the top of the photo (0.487 = the hands-at-the-bangs to collar crop).
const MELT_CENTER_FROM_TOP = 0.487;
// 1 = photo exactly fills the screen; lower zooms out (the sides then stretch and fade)
const MELT_ZOOM = MELT_IS_PHONE ? 1.0 : 0.85;
const MELT_FOCUS = MELT_IS_PHONE  // where the sharp centre sits (0..1 across, 0..1 bottom to top)
  ? { x: 0.5, y: 0.58 }             // phone: the face in the portrait photo
  : { x: 0.5, y: 0.52 };            // desktop: the face

const Melt = (() => {
  const canvas = document.getElementById("melt");
  const fallback = document.getElementById("melt-fallback");
  const counter = document.getElementById("melt-counter");
  const sidebar = document.querySelector(".sidebar");

  let current = 0;
  let visible = false;
  let started = false;
  let useFallbackMode = false;
  let fallbackTimer = null;
  let rafId = null;
  let draw = null;      // set once WebGL is ready

  function updateCounter() {
    if (MELT_PHOTOS.length < 2 || !MELT_SHOW_COUNTER) { counter.textContent = ""; return; }
    counter.textContent = String(current + 1).padStart(2, "0") + " / " + String(MELT_PHOTOS.length).padStart(2, "0");
  }

  function useFallback() {
    useFallbackMode = true;
    canvas.style.display = "none";
    fallback.src = MELT_PHOTOS[current];
    fallback.classList.toggle("show", visible);
    clearInterval(fallbackTimer);
    if (MELT_PHOTOS.length < 2) return;
    fallbackTimer = setInterval(() => {
      if (!visible) return;
      current = (current + 1) % MELT_PHOTOS.length;
      fallback.src = MELT_PHOTOS[current];
      updateCounter();
    }, MELT_HOLD_SECONDS * 1000);
  }

  const VERT = `
    attribute vec2 p;
    varying vec2 vUv;
    void main() {
      vUv = p * 0.5 + 0.5;
      gl_Position = vec4(p, 0.0, 1.0);
    }`;

  const COMMON = `
    precision highp float;
    varying vec2 vUv;
    vec2 hash(vec2 p) {
      p = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)));
      return -1.0 + 2.0 * fract(sin(p) * 43758.5453123);
    }
    float noise(vec2 p) {
      vec2 i = floor(p), f = fract(p);
      vec2 u = f * f * (3.0 - 2.0 * f);
      return mix(mix(dot(hash(i), f), dot(hash(i + vec2(1, 0)), f - vec2(1, 0)), u.x),
                 mix(dot(hash(i + vec2(0, 1)), f - vec2(0, 1)), dot(hash(i + vec2(1, 1)), f - vec2(1, 1)), u.x), u.y);
    }
    float fbm(vec2 p) {
      float v = 0.0, a = 0.5;
      for (int i = 0; i < 4; i++) { v += a * noise(p); p = p * 2.03 + 11.7; a *= 0.5; }
      return v;
    }`;

  // PASS 1: the feedback loop. A slow radial zoom-blur: the photo looms toward
  // you, and everything away from the centre streaks outward and lingers.
  const FEED = COMMON + `
    uniform sampler2D uA;       // current photo
    uniform sampler2D uB;       // next photo
    uniform sampler2D uPrev;    // last frame of the loop
    uniform vec2 uSizeA;
    uniform vec2 uSizeB;
    uniform vec2 uRes;
    uniform float uTime;        // slowed-down time, for the liquid drift
    uniform float uLoom;        // 0..1, how far the photo has loomed in
    uniform float uMix;         // 0 = photo A, 1 = photo B
    uniform vec2 uFocus;        // centre of the zoom, 0..1
    uniform float uEdgeStart;
    uniform float uFeedback;
    uniform float uStreak;
    uniform float uSpread;
    uniform float uCenterTop;
    uniform float uZoom;

    vec2 cover(vec2 uv, vec2 img) {
      float rs = uRes.x / uRes.y, ri = img.x / img.y;
      vec2 s = rs > ri ? vec2(1.0, ri / rs) : vec2(rs / ri, 1.0);
      s /= uZoom;
      float cy = clamp(1.0 - uCenterTop, s.y * 0.5, 1.0 - s.y * 0.5);
      return (uv - 0.5) * s + vec2(0.5, cy);
    }
    vec3 photoAt(sampler2D t, vec2 p, vec2 size) {
      vec2 q = cover(p, size);
      vec3 fg = texture2D(t, clamp(q, 0.001, 0.999)).rgb;
      // 1 at and beyond the photo's left/right edges, easing to 0 a little way inside
      float edge = 1.0 - smoothstep(0.0, 0.12, min(q.x, 1.0 - q.x));
      if (edge <= 0.0) return fg;
      // beyond the photo: stretch its edge pixels outward, blurring more and
      // fading slowly into black the further they travel
      float d = max(max(-q.x, q.x - 1.0), 0.0);
      float r = 0.006 + d * 0.18;
      vec2 c = vec2(clamp(q.x, 0.004, 0.996), q.y);
      vec3 st = vec3(0.0);
      for (int i = -2; i <= 2; i++) {
        for (int j = -2; j <= 2; j++) {
          st += texture2D(t, clamp(c + vec2(float(i) * 0.4, float(j)) * r, 0.001, 0.999)).rgb;
        }
      }
      st /= 25.0;
      st *= 1.0 / (1.0 + d * 3.0);
      return mix(fg, st, edge);
    }
    vec3 photo(vec2 p, float k) {
      vec3 a = photoAt(uA, p, uSizeA);
      if (k <= 0.0) return a;
      vec3 b = photoAt(uB, p, uSizeB);
      return mix(a, b, k);
    }

    void main() {
      vec2 uv = vUv;
      float aspect = uRes.x / uRes.y;
      float t = uTime;
      float meltWave = sin(uMix * 3.14159) * 0.3;   // extra melt during a photo change (kept gentle)

      // distance from the focus point, corrected for screen shape
      vec2 dir = uv - uFocus;
      float r = length(dir * vec2(aspect, 1.0)) / max(aspect, 1.0) * 1.6;
      float edge = smoothstep(uEdgeStart, uEdgeStart + 0.6, r + meltWave * 0.2);

      // slow painterly drift, stronger away from the centre
      vec2 q = vec2(uv.x * aspect, uv.y);
      vec2 flow = vec2(fbm(q * 1.1 + vec2(0.0, t * 0.12)), fbm(q * 1.1 + vec2(7.3, -t * 0.1)));

      // the photo looms in: a slow zoom toward the focus point
      float zoom = 1.0 + 0.07 * uLoom;
      vec2 base = uFocus + dir / zoom + flow * 0.018 * edge;

      // dissolve for photo changes (only used with more than one photo)
      float n = fbm(q * 2.5 + t * 0.15) * 0.5 + 0.5;
      float k = smoothstep(n - 0.45, n + 0.45, uMix * 1.9 - 0.45);  // wide, soft dissolve

      // rays: streak strength varies with the angle around the face, so the
      // smear breaks into visible lines instead of an even haze
      float ang = atan(dir.y, dir.x * aspect);
      float rays = fbm(vec2(cos(ang), sin(ang)) * 9.0 + vec2(t * 0.03, -t * 0.02)) * 0.5 + 0.5;
      rays = smoothstep(0.2, 0.85, rays);

      // radial zoom blur: average the photo along the line toward the centre
      vec3 fresh = vec3(0.0);
      float total = 0.0;
      float len = uStreak * edge * (1.0 + meltWave) * mix(0.35, 1.6, rays);
      for (int i = 0; i < 14; i++) {
        float s = float(i) / 13.0;
        float w = 1.0 - s * 0.7;
        fresh += photo(base - (base - uFocus) * s * len, k) * w;
        total += w;
      }
      fresh /= total;

      // the previous frame, scaled up from the focus so it streams outward
      vec2 fuv = uFocus + (uv - uFocus) * (1.0 - uSpread * (1.0 + meltWave) * mix(0.4, 1.8, rays)) + flow * 0.0012 * edge;
      vec2 step = (fuv - uFocus) * 0.012;
      vec3 fb = texture2D(uPrev, fuv).rgb * 0.3;
      fb += texture2D(uPrev, fuv - step).rgb * 0.25;
      fb += texture2D(uPrev, fuv - step * 2.0).rgb * 0.2;
      fb += texture2D(uPrev, fuv + step).rgb * 0.15;
      fb += texture2D(uPrev, fuv + step * 2.0).rgb * 0.1;

      // centre = clean photo, outside = streaking feedback
      float persist = clamp(edge * uFeedback, 0.0, 0.985);
      gl_FragColor = vec4(mix(fresh, fb, persist), 1.0);
    }`;

  // PASS 2: show the loop on screen, darkened behind the sidebar
  const SHOW = COMMON + `
    uniform sampler2D uImg;
    uniform vec2 uRes;
    uniform vec2 uMouse;
    uniform float uSidebar;
    void main() {
      vec2 uv = vUv;
      vec3 col = texture2D(uImg, uv).rgb;
      float aspect = uRes.x / uRes.y;
      float d = distance(vec2(uv.x * aspect, uv.y), vec2(uMouse.x * aspect, uMouse.y));
      col *= 1.0 + exp(-d * d * 10.0) * 0.08;               // cursor lifts the light a little
      float vig = smoothstep(1.3, 0.35, length((uv - 0.5) * vec2(1.0, 1.15)));
      col *= mix(0.65, 1.0, vig);
      float side = smoothstep(uSidebar + 0.12, uSidebar * 0.35, uv.x);
      col *= 1.0 - 0.72 * side;                              // keep the sidebar readable
      gl_FragColor = vec4(col, 1.0);
    }`;

  function start() {
    started = true;
    updateCounter();
    const gl = canvas.getContext("webgl", { antialias: false, premultipliedAlpha: false });
    if (!gl) return useFallback();

    function compile(type, src) {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    }
    function program(fragSrc, names) {
      const prog = gl.createProgram();
      gl.attachShader(prog, compile(gl.VERTEX_SHADER, VERT));
      gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, fragSrc));
      gl.bindAttribLocation(prog, 0, "p");
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
      const u = {};
      names.forEach(n => u[n] = gl.getUniformLocation(prog, n));
      return { prog, u };
    }

    let feed, show;
    try {
      feed = program(FEED, ["uA", "uB", "uPrev", "uSizeA", "uSizeB", "uRes", "uTime", "uLoom", "uMix",
        "uFocus", "uEdgeStart", "uFeedback", "uStreak", "uSpread", "uCenterTop", "uZoom"]);
      show = program(SHOW, ["uImg", "uRes", "uMouse", "uSidebar"]);
    } catch (err) {
      console.warn("Melt shader failed, showing plain photos instead.", err);
      return useFallback();
    }

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    function setupTexture(tex) {
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }

    // two render targets that take turns: read last frame, write this one
    let targets = [];
    function makeTargets() {
      targets.forEach(tg => { gl.deleteTexture(tg.tex); gl.deleteFramebuffer(tg.fbo); });
      targets = [0, 1].map(() => {
        const tex = gl.createTexture();
        setupTexture(tex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, canvas.width, canvas.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        const fbo = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
        gl.clearColor(0, 0, 0, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
        return { tex, fbo };
      });
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    const textures = [];
    function loadTexture(src) {
      return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => {
          try {
            const tex = gl.createTexture();
            setupTexture(tex);
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, img);
            resolve({ tex, w: img.naturalWidth, h: img.naturalHeight });
          } catch (err) {
            reject(err); // opened straight from disk: browsers block this
          }
        };
        img.onerror = reject;
        img.src = src;
      });
    }

    // mouse, smoothed so the trails lag behind like something heavy
    const target = { x: 0.5, y: 0.5 };
    const mouse = { x: 0.5, y: 0.5, vx: 0, vy: 0, force: 0 };
    const focus = { x: MELT_FOCUS.x, y: MELT_FOCUS.y };
    function onMove(x, y) {
      target.x = x / window.innerWidth;
      target.y = 1 - y / window.innerHeight;
    }
    window.addEventListener("mousemove", e => onMove(e.clientX, e.clientY));
    window.addEventListener("touchmove", e => {
      const t = e.touches[0];
      if (t) onMove(t.clientX, t.clientY);
    }, { passive: true });

    function resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      canvas.width = Math.round(window.innerWidth * dpr);
      canvas.height = Math.round(window.innerHeight * dpr);
      makeTargets();
    }
    window.addEventListener("resize", resize);
    resize();

    let next = 1;
    let mixValue = 0;
    let melting = false;
    let meltStart = 0;
    let holdStart = performance.now();
    let ping = 0;

    function startTransition() {
      if (!visible || melting || MELT_PHOTOS.length < 2) return;
      melting = true;
      meltStart = performance.now();
    }
    // clicking the empty right side of the homepage skips to the next photo
    document.getElementById("image-container").addEventListener("click", startTransition);
    canvas.addEventListener("click", startTransition);

    draw = function frame(now) {
      if (!textures[0]) { rafId = null; return; } // first photo not in yet; loading restarts the loop
      const px = mouse.x, py = mouse.y;
      mouse.x += (target.x - mouse.x) * 0.035;
      mouse.y += (target.y - mouse.y) * 0.035;
      mouse.vx = mouse.x - px;
      mouse.vy = mouse.y - py;
      const speed = Math.hypot(mouse.vx, mouse.vy);
      mouse.force += (Math.min(speed * 120, 1) - mouse.force) * 0.03;

      if (!melting && (now - holdStart) / 1000 > MELT_HOLD_SECONDS) startTransition();
      if (melting) {
        const p = Math.min((now - meltStart) / 1000 / MELT_SECONDS, 1);
        mixValue = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
        if (p >= 1) {
          melting = false;
          mixValue = 0;
          current = next;
          next = (current + 1) % textures.length;
          holdStart = now;
          updateCounter();
        }
      }

      const A = textures[current], B = textures[next];
      const read = targets[ping], write = targets[1 - ping];

      // pass 1: feedback loop into the off-screen target
      gl.bindFramebuffer(gl.FRAMEBUFFER, write.fbo);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.useProgram(feed.prog);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, A.tex);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, B.tex);
      gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, read.tex);
      gl.uniform1i(feed.u.uA, 0);
      gl.uniform1i(feed.u.uB, 1);
      gl.uniform1i(feed.u.uPrev, 2);
      gl.uniform2f(feed.u.uSizeA, A.w, A.h);
      gl.uniform2f(feed.u.uSizeB, B.w, B.h);
      gl.uniform2f(feed.u.uRes, canvas.width, canvas.height);
      gl.uniform1f(feed.u.uTime, now / 1000 * MELT_SPEED);
      gl.uniform1f(feed.u.uMix, mixValue);
      gl.uniform1f(feed.u.uCenterTop, MELT_CENTER_FROM_TOP);
      gl.uniform1f(feed.u.uZoom, MELT_ZOOM);
      // the zoom centre drifts gently toward the cursor
      focus.x += (MELT_FOCUS.x + (mouse.x - 0.5) * 0.3 - focus.x) * 0.01;
      focus.y += (MELT_FOCUS.y + (mouse.y - 0.5) * 0.3 - focus.y) * 0.01;
      gl.uniform2f(feed.u.uFocus, focus.x, focus.y);
      gl.uniform1f(feed.u.uLoom, MELT_LOOM_AMOUNT * (0.5 - 0.5 * Math.cos(now / 1000 / MELT_LOOM_SECONDS * Math.PI * 2)));
      gl.uniform1f(feed.u.uEdgeStart, MELT_EDGE_START);
      gl.uniform1f(feed.u.uFeedback, MELT_FEEDBACK);
      gl.uniform1f(feed.u.uStreak, MELT_STREAK);
      gl.uniform1f(feed.u.uSpread, MELT_SPREAD);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      // pass 2: draw it to the screen
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.useProgram(show.prog);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, write.tex);
      gl.uniform1i(show.u.uImg, 0);
      gl.uniform2f(show.u.uRes, canvas.width, canvas.height);
      gl.uniform2f(show.u.uMouse, mouse.x, mouse.y);
      gl.uniform1f(show.u.uSidebar, window.innerWidth <= 768 ? 0.55 : (sidebar ? sidebar.offsetWidth / window.innerWidth : 0.3));
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      ping = 1 - ping;
      rafId = visible ? requestAnimationFrame(frame) : null;
    };

    loadTexture(MELT_PHOTOS[0]).then(first => {
      textures[0] = first;
      textures[1] = first; // placeholder until photo 2 arrives
      canvas.classList.add("ready");
      holdStart = performance.now();
      if (visible && !rafId) rafId = requestAnimationFrame(draw);
      MELT_PHOTOS.slice(1).reduce((chain, src, i) =>
        chain.then(() => loadTexture(src).then(t => { textures[i + 1] = t; })), Promise.resolve()
      ).catch(err => console.warn("A melt photo failed to load", err));
    }).catch(err => {
      console.warn("Melt could not start, showing plain photos instead.", err);
      useFallback();
    });
  }

  return {
    show() {
      visible = true;
      document.body.classList.add("melt-home");
      if (!started) start();
      if (useFallbackMode) fallback.classList.add("show");
      if (draw && !rafId) rafId = requestAnimationFrame(draw);
    },
    hide() {
      visible = false;  // the animation loop stops itself, so it costs nothing while hidden
      document.body.classList.remove("melt-home");
      fallback.classList.remove("show");
    },
  };
})();
