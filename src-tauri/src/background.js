(() => {
  if (location.origin !== 'https://pokeidle.io' || !/^\/app\/?$/.test(location.pathname)) return;
  const bridge = window.chrome?.webview;
  if (!bridge) return;

  let trainer;
  let gameSocket;
  let hunt;
  let huntSlug;
  const sightings = new Map();
  const report = (kind, data) => bridge.postMessage('idledeck:' + JSON.stringify({kind, ...data}));
  const number = value => {
    const text = String(value ?? '').trim();
    if (!/^\d+$|^\d{1,3}(?:[.,\s]\d{3})+$/.test(text)) return;
    const level = Number(text.replace(/\D/g, ''));
    if (Number.isSafeInteger(level) && level > 0) return level;
  };

  function identify(name, level) {
    name = String(name ?? '').trim();
    level = number(level);
    if (!name || name === '—' || !level || (name === trainer?.name && level === trainer?.level)) return;
    trainer = {name, level};
    report('trainer', trainer);
  }

  function currentHunt() {
    const map = document.querySelector('#eco-painel[aria-hidden="false"] #eco-onde, #hud-hunt[data-poke-id]');
    return hunt || map?.textContent.split(' · ')[0].trim() || huntSlug?.replaceAll('-', ' ');
  }

  function shiny(kind, pokemon, level) {
    pokemon = typeof pokemon === 'string' ? pokemon.trim() : undefined;
    level = number(level);
    if (!trainer || !pokemon) return;
    report(kind, {pokemon, level, hunt: currentHunt()});
  }

  function seen(slot, name, level) {
    const id = typeof slot === 'number' || typeof slot === 'string' ? slot : undefined;
    const identity = name + '|' + level;
    if (id != null && sightings.get(id) === identity) return;
    if (id != null) {
      if (sightings.size >= 128) sightings.delete(sightings.keys().next().value);
      sightings.set(id, identity);
    }
    shiny('seen', name, level);
  }

  function receive(event) {
    const text = event.data;
    if (typeof text !== 'string' || text.length > 6_000_000) return;
    if (!/^\{\s*"t"\s*:\s*"(?:batalha|campo(?:\.init)?|welcome)"/.test(text)) return;
    if (!/"(?:sh|shiny)"\s*:\s*(?:true|1)(?!\d)|"(?:welcome|campo\.init|hunt|levelup)"|"fora"\s*:\s*\[[^\]]/.test(text)) return;
    let packet;
    try { packet = JSON.parse(text); } catch { return; }
    if (packet.t === 'welcome') {
      identify(packet.estado?.nick, packet.estado?.level);
      hunt = undefined;
      huntSlug = packet.estado?.huntSlug || undefined;
      sightings.clear();
    } else if (packet.t === 'campo' || packet.t === 'campo.init') {
      if (packet.t === 'campo.init' && (packet.centro || packet.casa)) { hunt = undefined; huntSlug = undefined; sightings.clear(); return; }
      for (const slot of packet.fora ?? []) sightings.delete(slot);
      for (const mob of packet.mobs ?? []) {
        if (mob.sh && mob.n && mob.nv && !mob.tr && !mob.dn && !mob.bn && mob.ti == null) seen(mob.s, mob.n, mob.nv);
      }
    } else if (packet.t === 'batalha') {
      for (const item of packet.ev ?? []) {
        if (item.k === 'hunt') {
          if (hunt !== item.nome) sightings.clear();
          hunt = item.nome;
        } else if (item.k === 'levelup' && item.quem === 'treinador') {
          identify(trainer?.name, item.level);
        } else if (item.k === 'capturado' && item.pokemon?.shiny) {
          shiny('captured', item.pokemon.nome, item.levelSelvagem || item.pokemon.level);
        } else if ((item.k === 'spawn' || item.k === 'bola') && item.shiny && item.nome) {
          seen(item.slot, item.nome, item.level || item.nivel);
        }
      }
    }
  }

  window.WebSocket = new Proxy(window.WebSocket, {
    construct(target, args, type) {
      const socket = Reflect.construct(target, args, type);
      if (socket.url === 'wss://pokeidle.io/') {
        gameSocket = socket;
        socket.addEventListener('message', receive);
        socket.addEventListener('close', () => {
          if (gameSocket !== socket || !trainer) return;
          trainer = hunt = huntSlug = undefined;
          sightings.clear();
          report('disconnected', {});
        });
      }
      return socket;
    }
  });

  function updateIdentity() {
    if (gameSocket?.readyState !== WebSocket.OPEN) return;
    const name = document.getElementById('tr-nick')?.textContent;
    const level = document.getElementById('tr-level')?.textContent;
    if (name && name.trim() !== '—') identify(name, level);
  }

  function updateScene() {
    document.documentElement?.classList.toggle('idledeck-background', document.hidden);
  }
  document.addEventListener('visibilitychange', updateScene);
  document.addEventListener('DOMContentLoaded', () => {
    const style = document.createElement('style');
    style.textContent = '.idledeck-background #cena { visibility: hidden !important; }';
    document.head.append(style);
    const observer = new MutationObserver(updateIdentity);
    for (const id of ['tr-nick', 'tr-level']) {
      const element = document.getElementById(id);
      if (element) observer.observe(element, {childList: true, characterData: true, subtree: true});
    }
    updateIdentity();
    updateScene();
  }, {once: true});
})();
