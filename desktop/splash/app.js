// The splash: asks the app to start, which opens Save State in its main window and
// closes this one once it is there. If Save State cannot be reached, this says
// so, with Try again and Close.
const words = navigator.language.toLowerCase().startsWith('pt')
  ? {
      lang: 'pt-BR',
      descriptor: 'Sua biblioteca de jogos, no seu PC',
      opening: 'Abrindo o Save State',
      title: 'O Save State não respondeu',
      why: 'Confira a conexão com a internet e tente de novo.',
      again: 'Tentar de novo',
      close: 'Fechar',
    }
  : {
      lang: 'en',
      descriptor: 'Your game library, on your PC',
      opening: 'Opening Save State',
      title: "Save State can't be reached",
      why: 'Check the internet connection, then try again.',
      again: 'Try again',
      close: 'Close',
    }

/** With no connection the answer comes at once: long enough for Try again to be seen to try. */
const TRIED_FOR = 600

const { invoke } = window.__TAURI__.core
const splash = document.getElementById('splash')
const status = document.getElementById('status')
const again = document.getElementById('again')

document.documentElement.lang = words.lang
document.getElementById('descriptor').textContent = words.descriptor
document.getElementById('title').textContent = words.title
document.getElementById('why').textContent = words.why
again.textContent = words.again
document.getElementById('close').textContent = words.close
document.getElementById('close').addEventListener('click', () => invoke('plugin:window|close'))

const wait = (ms) => new Promise((done) => setTimeout(done, ms))

// The light waits for both of its pictures, or it would cross a room with a piece missing.
const drawn = Promise.all(
  ['unlit', 'lit'].map((id) =>
    document
      .getElementById(id)
      .decode()
      .catch(() => {}),
  ),
)

async function start(retry) {
  // Try again goes away with the rest: the focus waits on the window's own part meanwhile.
  if (document.activeElement === again) splash.focus()
  splash.dataset.state = 'opening'
  status.textContent = words.opening
  // From the dark again: read, so the browser sees the class gone before it is back.
  splash.classList.remove('light')
  void splash.offsetWidth
  drawn.then(() => {
    if (splash.dataset.state === 'opening') splash.classList.add('light')
  })
  const tried = retry ? wait(TRIED_FOR) : undefined
  try {
    // Answers once Save State is in the main window, which then closes this one.
    await invoke('start')
  } catch {
    await tried
    splash.dataset.state = 'unreachable'
    status.textContent = ''
    again.focus()
  }
}

again.addEventListener('click', () => start(true))
start(false)
