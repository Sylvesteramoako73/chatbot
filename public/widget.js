(function () {
  var scriptTag = document.currentScript;
  var CHAT_API_URL = (scriptTag && scriptTag.getAttribute("data-api-url")) || "http://localhost:3000/api/chat";
  var SITE_KEY = scriptTag && scriptTag.getAttribute("data-site-key");
  var API_BASE = CHAT_API_URL.replace(/\/api\/chat\/?$/, "");
  var HANDOFF_URL = API_BASE + "/api/chat/handoff";
  var NAME_URL = API_BASE + "/api/chat/name";
  var CONFIG_URL = API_BASE + "/api/chat/config";
  var OPTIONS_SEPARATOR = "\u001e"; // the server puts this before the project list in a reply
  var GREETING_DELAY_MS = 45000;

  if (!SITE_KEY) {
    console.error("Website chatbot widget: missing data-site-key attribute on the <script> tag.");
    return;
  }

  function getSessionId() {
    var key = "wcb_session_id";
    var id = localStorage.getItem(key);
    if (!id) {
      id = (crypto && crypto.randomUUID) ? crypto.randomUUID() : "sess-" + Date.now() + "-" + Math.random().toString(16).slice(2);
      localStorage.setItem(key, id);
    }
    return id;
  }

  var sessionId = getSessionId();
  var handoffActive = localStorage.getItem("wcb_handoff_" + sessionId) === "1";

  var style = document.createElement("style");
  style.textContent =
    "#wcb-toggle{position:fixed;bottom:20px;right:20px;width:56px;height:56px;border-radius:50%;background:#111;color:#fff;border:none;cursor:pointer;font-size:24px;box-shadow:0 4px 12px rgba(0,0,0,.2);z-index:999999}" +
    "#wcb-panel{position:fixed;bottom:88px;right:20px;width:340px;max-width:calc(100vw - 40px);height:480px;max-height:calc(100vh - 120px);background:#fff;border-radius:12px;box-shadow:0 8px 30px rgba(0,0,0,.25);display:none;flex-direction:column;overflow:hidden;z-index:999999;font-family:system-ui,sans-serif}" +
    "#wcb-panel.open{display:flex}" +
    "#wcb-header{background:#111;color:#fff;padding:12px 16px;font-weight:600;display:flex;justify-content:space-between;align-items:center}" +
    "#wcb-human{background:none;border:1px solid rgba(255,255,255,.4);color:#fff;font-size:11px;padding:4px 8px;border-radius:20px;cursor:pointer}" +
    "#wcb-human:disabled{opacity:.5;cursor:default}" +
    "#wcb-messages{flex:1;overflow-y:auto;padding:12px;font-size:14px}" +
    ".wcb-msg{margin-bottom:10px;line-height:1.4;white-space:pre-wrap}" +
    ".wcb-msg.user{text-align:right;color:#111}" +
    ".wcb-msg.bot{text-align:left;color:#333}" +
    ".wcb-msg.agent{text-align:left;color:#0b7a3b}" +
    ".wcb-msg.agent::before{content:'Team: '}" +
    ".wcb-msg.system{text-align:center;color:#888;font-size:12px;font-style:italic}" +
    "#wcb-input-row{display:flex;border-top:1px solid #eee}" +
    "#wcb-input{flex:1;border:none;padding:12px;font-size:14px;outline:none}" +
    "#wcb-send{border:none;background:#111;color:#fff;padding:0 16px;cursor:pointer}" +
    ".wcb-name-form{display:flex;gap:6px;margin:4px 0 10px}" +
    ".wcb-name-form input{flex:1;border:1px solid #ddd;border-radius:6px;padding:8px;font-size:13px;min-width:0}" +
    ".wcb-name-form button{border:none;background:#111;color:#fff;border-radius:6px;padding:8px 12px;font-size:13px;cursor:pointer}" +
    ".wcb-typing{display:inline-flex;gap:3px;padding:2px 0}" +
    ".wcb-typing span{width:6px;height:6px;border-radius:50%;background:#999;animation:wcb-bounce 1.1s infinite ease-in-out}" +
    ".wcb-typing span:nth-child(2){animation-delay:0.15s}" +
    ".wcb-typing span:nth-child(3){animation-delay:0.3s}" +
    ".wcb-options{margin:2px 0 12px;padding:10px;border:1px solid #e5e5e5;border-radius:10px;background:#fafafa}" +
    ".wcb-options-caption{font-size:12px;color:#666;margin:0 0 4px}" +
    ".wcb-options label{display:flex;align-items:center;gap:8px;padding:6px 2px;font-size:13px;color:#222;cursor:pointer}" +
    ".wcb-options input{width:16px;height:16px;margin:0;accent-color:#111;cursor:pointer}" +
    ".wcb-options button{margin-top:6px;width:100%;border:none;background:#111;color:#fff;border-radius:6px;padding:8px;font-size:13px;cursor:pointer}" +
    ".wcb-options button:disabled{opacity:.4;cursor:default}" +
    "@keyframes wcb-bounce{0%,60%,100%{transform:translateY(0);opacity:.5}30%{transform:translateY(-4px);opacity:1}}";
  document.head.appendChild(style);

  var toggle = document.createElement("button");
  toggle.id = "wcb-toggle";
  toggle.textContent = "💬";
  document.body.appendChild(toggle);

  var panel = document.createElement("div");
  panel.id = "wcb-panel";
  panel.innerHTML =
    '<div id="wcb-header"><span>Chat with us</span><button id="wcb-human">Talk to a person</button></div>' +
    '<div id="wcb-messages"></div>' +
    '<div id="wcb-input-row">' +
    '<input id="wcb-input" type="text" placeholder="Ask a question..." />' +
    '<button id="wcb-send">Send</button>' +
    "</div>";
  document.body.appendChild(panel);

  var userInteracted = false;

  toggle.addEventListener("click", function () {
    var isFirstOpen = !userInteracted && !handoffActive && localStorage.getItem("wcb_greeted_" + sessionId) !== "1";
    userInteracted = true;
    panel.classList.toggle("open");
    loadConfig();
    if (isFirstOpen) showGreeting();
  });

  var messagesEl = panel.querySelector("#wcb-messages");
  var inputEl = panel.querySelector("#wcb-input");
  var sendEl = panel.querySelector("#wcb-send");
  var humanEl = panel.querySelector("#wcb-human");
  var history = [];

  // The visitor has to give their name before the bot will help. Anything they type first is held
  // here and sent automatically once the name is in, so nothing they asked gets lost.
  var NAME_KEY = "wcb_name_" + sessionId;
  var pendingQuestions = [];
  function knownName() {
    return localStorage.getItem(NAME_KEY);
  }

  // The business's projects, shown as tick boxes so visitors don't have to type them.
  // Loaded the first time the visitor opens the chat, not on every page view, so a visitor who
  // never chats doesn't wake the server's database.
  var projectOptions = [];
  var configRequested = false;
  function loadConfig() {
    if (configRequested) return;
    configRequested = true;
    fetch(CONFIG_URL + "?siteKey=" + encodeURIComponent(SITE_KEY))
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (cfg) {
        if (cfg && Array.isArray(cfg.projectOptions)) projectOptions = cfg.projectOptions;
      })
      .catch(function () {});
  }

  function joinChoices(list) {
    if (list.length === 1) return list[0];
    return list.slice(0, -1).join(", ") + " and " + list[list.length - 1];
  }

  function showOptions(options, caption) {
    if (!options || !options.length) return;
    messagesEl.querySelectorAll(".wcb-options").forEach(function (el) { el.remove(); });
    var box = document.createElement("div");
    box.className = "wcb-options";
    if (caption) {
      var cap = document.createElement("div");
      cap.className = "wcb-options-caption";
      cap.textContent = caption;
      box.appendChild(cap);
    }
    options.forEach(function (opt) {
      var label = document.createElement("label");
      var cb = document.createElement("input");
      cb.type = "checkbox";
      cb.value = opt;
      label.appendChild(cb);
      label.appendChild(document.createTextNode(opt));
      box.appendChild(label);
    });
    var btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = "Continue";
    btn.disabled = true;
    box.appendChild(btn);
    box.addEventListener("change", function () {
      btn.disabled = !box.querySelector("input:checked");
    });
    btn.addEventListener("click", function () {
      var picked = Array.prototype.map.call(box.querySelectorAll("input:checked"), function (cb) { return cb.value; });
      if (!picked.length) return;
      box.remove();
      userInteracted = true;
      sendText("I'm interested in " + joinChoices(picked) + ".", false);
    });
    messagesEl.appendChild(box);
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  function addMessage(role, text) {
    var div = document.createElement("div");
    div.className = "wcb-msg " + role;
    div.textContent = text;
    messagesEl.appendChild(div);
    messagesEl.scrollTop = messagesEl.scrollHeight;
    return div;
  }

  // Reveals text at a steady, readable pace regardless of how bursty the underlying network
  // chunks are — Groq generates fast enough that raw pass-through can look like the whole
  // reply landed at once instead of streaming in.
  function createRevealer(el) {
    var full = "";
    var pending = "";
    var timer = null;
    var waiters = [];

    function tick() {
      if (!pending.length) {
        timer = null;
        var toResolve = waiters;
        waiters = [];
        toResolve.forEach(function (resolve) { resolve(); });
        return;
      }
      var take = Math.min(2, pending.length);
      full += pending.slice(0, take);
      pending = pending.slice(take);
      el.textContent = full;
      messagesEl.scrollTop = messagesEl.scrollHeight;
      timer = setTimeout(tick, 20);
    }

    return {
      push: function (text) {
        pending += text;
        if (!timer) tick();
      },
      drain: function () {
        return new Promise(function (resolve) {
          if (!timer && !pending.length) resolve();
          else waiters.push(resolve);
        });
      },
      text: function () {
        return full + pending;
      },
    };
  }

  function setHandoffActive() {
    handoffActive = true;
    localStorage.setItem("wcb_handoff_" + sessionId, "1");
    humanEl.textContent = "Connected";
    humanEl.disabled = true;
  }

  if (handoffActive) {
    humanEl.textContent = "Connected";
    humanEl.disabled = true;
  }

  // "Talk to a person" also needs a name first, so the team knows who they're talking to.
  var pendingHandoff = false;
  async function requestHandoff() {
    humanEl.disabled = true;
    openLiveStream();
    try {
      var res = await fetch(HANDOFF_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ siteKey: SITE_KEY, sessionId: sessionId }),
      });
      if (!res.ok) throw new Error("handoff request failed");
      setHandoffActive();
      addMessage("system", "Connecting you to our team. They'll reply here shortly.");
    } catch (e) {
      humanEl.disabled = false;
      addMessage("system", "Couldn't reach our team right now. Please try again.");
    }
  }

  humanEl.addEventListener("click", function () {
    userInteracted = true;
    if (!knownName()) {
      pendingHandoff = true;
      if (!messagesEl.querySelector(".wcb-name-form")) {
        addMessage("bot", "Sure. May I have your name first, so our team knows who they're speaking with?");
      }
      showNameForm();
      return;
    }
    requestHandoff();
  });

  // Team replies from the dashboard arrive here, pushed live — no page reload needed. A "handoff"
  // event means the bot itself escalated (it couldn't answer), so the widget switches into the
  // same silent-relay mode as clicking "Talk to a person" would.
  // The stream opens only once this visitor has started a chat (now or on an earlier page), so a
  // visitor who only reads the page doesn't keep the server and its database awake.
  var LIVE_KEY = "wcb_live_" + sessionId;
  var streamOpen = false;
  function openLiveStream() {
    if (streamOpen) return;
    streamOpen = true;
    localStorage.setItem(LIVE_KEY, "1");
    try {
      var streamUrl = API_BASE + "/api/chat/stream?siteKey=" + encodeURIComponent(SITE_KEY) + "&sessionId=" + encodeURIComponent(sessionId);
      var stream = new EventSource(streamUrl);
      stream.onmessage = function (event) {
        var data = JSON.parse(event.data);
        if (data.type === "handoff") setHandoffActive();
        addMessage(data.role || "agent", data.content);
      };
    } catch (e) {
      // EventSource unsupported — live team replies just won't show; not fatal to the rest of the widget.
    }
  }
  if (handoffActive || localStorage.getItem(LIVE_KEY) === "1") openLiveStream();

  // Cumulative across page loads, not per-page — a visitor clicking between pages at 20s each
  // should still get greeted once they've spent 45s on the site in total, not have the timer
  // restart on every navigation.
  function getFirstSeenAt() {
    var key = "wcb_first_seen_" + sessionId;
    var value = localStorage.getItem(key);
    if (!value) {
      value = String(Date.now());
      localStorage.setItem(key, value);
    }
    return Number(value);
  }

  function showNameForm() {
    var existingForm = messagesEl.querySelector(".wcb-name-form input");
    if (existingForm) {
      existingForm.focus();
      return;
    }
    var formDiv = document.createElement("div");
    formDiv.className = "wcb-name-form";
    formDiv.innerHTML = '<input type="text" placeholder="Your name" /><button type="button">Send</button>';
    var nameInput = formDiv.querySelector("input");

    function submitName() {
      var name = nameInput.value.trim();
      if (!name) return;
      formDiv.remove();
      fetch(NAME_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ siteKey: SITE_KEY, sessionId: sessionId, name: name }),
      })
        .catch(function () {
          // Don't block the visitor over a failed save — the bot still learns the name from the chat.
        })
        .then(function () {
          localStorage.setItem(NAME_KEY, name);
          if (pendingHandoff) {
            pendingHandoff = false;
            addMessage("bot", "Thank you, " + name + ".");
            requestHandoff().then(function () {
              if (pendingQuestions.length) {
                var heldForTeam = pendingQuestions.join("\n");
                pendingQuestions = [];
                sendText(heldForTeam, true);
              }
            });
            return;
          }
          if (pendingQuestions.length) {
            var held = pendingQuestions.join("\n");
            pendingQuestions = [];
            addMessage("bot", "Thank you, " + name + ".");
            sendText(held, true);
          } else {
            addMessage("bot", "Nice to meet you, " + name + ". What can I help you with today?");
            // Optional shortcut: tick a project, or just type any question instead.
            if (projectOptions.length) showOptions(projectOptions, "Interested in one of our projects? Tick any, or just type your question below.");
          }
        });
    }

    formDiv.querySelector("button").addEventListener("click", submitName);
    nameInput.addEventListener("keydown", function (e) {
      if (e.key === "Enter") submitName();
    });

    messagesEl.appendChild(formDiv);
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  // Shared by the idle-timer greeting below and the toggle button's first-ever click — whichever
  // happens first shows the welcome + name prompt; "wcb_greeted_" makes sure it only happens once.
  function showGreeting() {
    localStorage.setItem("wcb_greeted_" + sessionId, "1");
    addMessage("bot", "Hi there! 👋 Looking for something specific? Happy to help — and how should I address you?");
    showNameForm();
  }

  function maybeShowGreeting() {
    if (userInteracted || handoffActive || localStorage.getItem("wcb_greeted_" + sessionId) === "1") return;
    userInteracted = true;
    panel.classList.add("open");
    showGreeting();
  }

  if (localStorage.getItem("wcb_greeted_" + sessionId) !== "1" && !handoffActive) {
    var remainingMs = GREETING_DELAY_MS - (Date.now() - getFirstSeenAt());
    setTimeout(maybeShowGreeting, Math.max(remainingMs, 0));
  }

  async function send() {
    var text = inputEl.value.trim();
    if (!text) return;
    userInteracted = true;
    inputEl.value = "";
    loadConfig();
    openLiveStream();

    if (!handoffActive && !knownName()) {
      addMessage("user", text);
      pendingQuestions.push(text);
      if (!messagesEl.querySelector(".wcb-name-form")) {
        addMessage("bot", "Before we start, may I have your name?");
      }
      showNameForm();
      return;
    }

    await sendText(text, false);
  }

  async function sendText(text, alreadyShown) {
    // Once the visitor sends anything, any earlier tick boxes are out of date.
    messagesEl.querySelectorAll(".wcb-options").forEach(function (el) { el.remove(); });
    if (!alreadyShown) addMessage("user", text);
    var historyForRequest = history.slice();
    history.push({ role: "user", content: text });

    if (handoffActive) {
      try {
        await fetch(CHAT_API_URL, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ siteKey: SITE_KEY, message: text, history: historyForRequest, sessionId: sessionId }),
        });
      } catch (e) {
        addMessage("system", "Couldn't send that — please try again.");
      }
      return;
    }

    var botDiv = addMessage("bot", "");
    botDiv.innerHTML = '<span class="wcb-typing"><span></span><span></span><span></span></span>';
    var revealer = createRevealer(botDiv);
    var firstChunk = true;
    var optionsMode = false;
    var optionsRaw = "";

    function pushChunk(str) {
      if (!str) return;
      if (optionsMode) {
        optionsRaw += str;
        return;
      }
      var sep = str.indexOf(OPTIONS_SEPARATOR);
      if (sep !== -1) {
        optionsMode = true;
        optionsRaw = str.slice(sep + 1);
        str = str.slice(0, sep);
        if (!str) return;
      }
      if (firstChunk) {
        firstChunk = false;
        botDiv.textContent = ""; // clear the typing indicator the moment real content starts
      }
      revealer.push(str);
    }

    try {
      var res = await fetch(CHAT_API_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ siteKey: SITE_KEY, message: text, history: historyForRequest, sessionId: sessionId }),
      });
      if (!res.body) {
        pushChunk(await res.text());
      } else {
        var reader = res.body.getReader();
        var decoder = new TextDecoder();
        while (true) {
          var chunk = await reader.read();
          if (chunk.done) break;
          pushChunk(decoder.decode(chunk.value, { stream: true }));
        }
      }
      await revealer.drain();
    } catch (e) {
      pushChunk(revealer.text() ? "" : "Sorry, something went wrong.");
      await revealer.drain();
    }

    history.push({ role: "assistant", content: revealer.text() });
    if (optionsRaw) {
      try {
        showOptions(JSON.parse(optionsRaw).options);
      } catch (e) {
        // ignore a malformed options payload; the reply text already asked the question
      }
    }
  }

  sendEl.addEventListener("click", send);
  inputEl.addEventListener("keydown", function (e) {
    if (e.key === "Enter") send();
  });
})();
