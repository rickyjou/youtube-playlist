import { useEffect, useRef, useState } from 'react'
import AddClipInput from './AddClipInput.jsx'
import { TimeField } from './PlaylistView.jsx'
import { buildShareUrl, isValidPlaylist, MAX_CLIPS } from '../lib/shareUrl.js'
import { shortenUrl } from '../lib/urlShortener.js'
import { parseYouTubeInput } from '../lib/youtubeInput.js'
import { describeClipProblem } from '../lib/playbackProblems.js'
import { formatTime } from '../lib/time.js'
import './MobileEditor.css'

const SHORTEN_TIMEOUT_MS = 10_000
const COPIED_NOTE_MS = 2000

function shortenWithTimeout(longUrl) {
  let timer
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), SHORTEN_TIMEOUT_MS)
  })
  return Promise.race([shortenUrl(longUrl), timeout]).finally(() => clearTimeout(timer))
}

// iOS only lets a page write to the clipboard during the user's tap, but the
// link exists only after the playlist and shortener requests finish. So the
// write starts in the tap with a promise of the text, resolved once the link
// is made. Returns null when the browser can't do this.
function startClipboardWrite(onDone) {
  if (typeof ClipboardItem === 'undefined' || typeof navigator.clipboard?.write !== 'function') return null
  let resolve
  let reject
  const text = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  const blob = text.then((link) => new Blob([link], { type: 'text/plain' }))
  try {
    navigator.clipboard
      .write([new ClipboardItem({ 'text/plain': blob })])
      .then(() => onDone(true), () => onDone(false))
  } catch {
    return null
  }
  return { resolve, reject }
}

function ClipRow({ index, clip, meta, isOpen, isLast, onToggle, onUpdateClip, onDeleteClip, onMoveClip }) {
  const title = meta?.title ?? clip.videoId
  const problem = describeClipProblem(meta)
  return (
    <li className={`mobile-clip${isOpen ? ' is-open' : ''}`}>
      <button type="button" className="mobile-clip-summary" aria-expanded={isOpen} onClick={onToggle}>
        {meta?.thumbnail && <img src={meta.thumbnail} alt="" width="48" height="36" loading="lazy" />}
        {problem && (
          <span className="mobile-clip-problem" role="img" aria-label={problem}>
            ⚠
          </span>
        )}
        <span className="mobile-clip-title">{title}</span>
        <span className="mobile-clip-length">{formatTime(Math.max(clip.end - clip.start, 0))}</span>
      </button>
      {isOpen && (
        <div className="mobile-clip-details">
          {problem && <p className="mobile-clip-problem-text">⚠ {problem}</p>}
          <TimeField
            label="Start"
            totalSeconds={clip.start}
            onChange={(value) => onUpdateClip(index, { start: value, end: clip.end })}
          />
          <TimeField
            label="End"
            totalSeconds={clip.end}
            onChange={(value) => onUpdateClip(index, { start: clip.start, end: value })}
            resetTo={meta?.durationSeconds ?? 0}
          />
          <div className="mobile-clip-actions">
            <button type="button" className="btn btn-secondary" onClick={() => onMoveClip(index, -1)} disabled={index === 0} aria-label="Move up">
              ↑ Up
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => onMoveClip(index, 1)} disabled={isLast} aria-label="Move down">
              ↓ Down
            </button>
            <button type="button" className="btn btn-danger" onClick={() => onDeleteClip(index)}>
              Delete
            </button>
          </div>
        </div>
      )}
    </li>
  )
}

export default function MobileEditor({
  playlist,
  metadata,
  totalSeconds,
  apiKey,
  onAddClips,
  onLoadPlaylist,
  onUpdateClip,
  onDeleteClip,
  onMoveClip,
}) {
  // status: idle | making | ready | stale | invalid
  const [share, setShare] = useState({ status: 'idle' })
  // '' | 'auto-copied' | 'tap-copy' | 'copied' | 'copy-failed'
  const [copyNote, setCopyNote] = useState('')
  const [openClipId, setOpenClipId] = useState(null)
  const linkRequestRef = useRef(0)
  const copyRequestRef = useRef(0)
  // Set by the Add tap; once that load changes the playlist, its link is made.
  const pendingLoadRef = useRef(null)
  const copiedTimerRef = useRef(null)
  const linkInputRef = useRef(null)

  useEffect(() => () => clearTimeout(copiedTimerRef.current), [])

  function showCopyNote(note) {
    clearTimeout(copiedTimerRef.current)
    setCopyNote(note)
    if (note === 'copied') copiedTimerRef.current = setTimeout(() => setCopyNote(''), COPIED_NOTE_MS)
  }

  function beginAutoCopy() {
    const request = ++copyRequestRef.current
    showCopyNote('')
    return startClipboardWrite((copied) => {
      if (request === copyRequestRef.current) showCopyNote(copied ? 'auto-copied' : 'tap-copy')
    })
  }

  async function makeLink(list, copy) {
    const request = ++linkRequestRef.current
    if (!isValidPlaylist(list)) {
      copy?.reject(new Error('Playlist cannot be shared'))
      setShare({ status: 'invalid' })
      return
    }
    setShare({ status: 'making' })
    const longUrl = buildShareUrl(list, window.location.origin + window.location.pathname)
    const shortUrl = await shortenWithTimeout(longUrl)
    if (request !== linkRequestRef.current) {
      copy?.reject(new Error('Playlist changed'))
      return
    }
    const link = shortUrl || longUrl
    setShare({ status: 'ready', link, shortenFailed: !shortUrl })
    if (copy) copy.resolve(link)
    else showCopyNote('tap-copy')
  }

  useEffect(() => {
    const pending = pendingLoadRef.current
    if (pending?.loaded) {
      pendingLoadRef.current = null
      makeLink(playlist, pending.copy)
      return
    }
    // Any other change makes a shown link out of date; drop one still in flight.
    linkRequestRef.current++
    copyRequestRef.current++
    showCopyNote('')
    setShare((current) => (current.status === 'idle' ? current : { status: 'stale' }))
    // makeLink is recreated each render; only playlist changes matter here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playlist])

  // Runs in the same tap as AddClipInput's own submit handler (the event bubbles here).
  function handleAddSubmit(event) {
    const input = event.target.querySelector('input')
    if (parseYouTubeInput(input?.value).type === 'invalid') return
    cancelPendingLoad()
    pendingLoadRef.current = { loaded: false, copy: beginAutoCopy() }
  }

  // A load that failed never resolves its clipboard write; end it before another one starts.
  function cancelPendingLoad() {
    pendingLoadRef.current?.copy?.reject(new Error('Superseded'))
    pendingLoadRef.current = null
  }

  function markLoaded() {
    if (pendingLoadRef.current) pendingLoadRef.current.loaded = true
  }

  function handleAddClips(clips, meta) {
    markLoaded()
    onAddClips(clips, meta)
  }

  function handleLoadPlaylist(clips, meta) {
    markLoaded()
    onLoadPlaylist(clips, meta)
  }

  function handleMakeLinkClick() {
    cancelPendingLoad()
    makeLink(playlist, beginAutoCopy())
  }

  function copyBySelecting() {
    const input = linkInputRef.current
    if (!input) return false
    input.focus()
    input.setSelectionRange(0, input.value.length)
    try {
      return document.execCommand('copy')
    } catch {
      return false
    }
  }

  async function handleCopy() {
    cancelPendingLoad()
    copyRequestRef.current++
    if (typeof navigator.clipboard?.writeText !== 'function') {
      showCopyNote(copyBySelecting() ? 'copied' : 'copy-failed')
      return
    }
    try {
      await navigator.clipboard.writeText(share.link)
      showCopyNote('copied')
    } catch {
      showCopyNote(copyBySelecting() ? 'copied' : 'copy-failed')
    }
  }

  async function handleShare() {
    try {
      await navigator.share({ url: share.link })
    } catch (e) {
      if (e?.name !== 'AbortError') console.error('Error sharing link:', e)
    }
  }

  const canShare = typeof navigator.share === 'function'
  const videoCount = `${playlist.length} ${playlist.length === 1 ? 'video' : 'videos'}`

  return (
    <div className="mobile-editor">
      <section className="mobile-step" onSubmit={handleAddSubmit}>
        <h2 className="mobile-step-label">1 · Paste playlist</h2>
        <AddClipInput apiKey={apiKey} onAddClips={handleAddClips} onLoadPlaylist={handleLoadPlaylist} />
      </section>

      <section className="mobile-step">
        <h2 className="mobile-step-label">2 · Share</h2>
        <div className="mobile-share-card">
          {playlist.length === 0 ? (
            <p>Paste a playlist above to get a share link.</p>
          ) : (
            <>
              <p className="mobile-share-summary">
                {videoCount} · {formatTime(totalSeconds)}
              </p>
              {share.status === 'making' && <p>Making link…</p>}
              {(share.status === 'idle' || share.status === 'stale' || share.status === 'invalid') && (
                <button type="button" className="btn btn-primary mobile-wide-btn" onClick={handleMakeLinkClick}>
                  {share.status === 'stale' ? 'Update share link' : 'Get share link'}
                </button>
              )}
              {share.status === 'invalid' && (
                <p role="alert">
                  This playlist can't be shared: links allow up to {MAX_CLIPS} clips, each ending within 24 hours and
                  starting before it ends.
                </p>
              )}
              {share.status === 'ready' && (
                <>
                  <input
                    ref={linkInputRef}
                    type="text"
                    readOnly
                    aria-label="Share link"
                    className="input-row-field mobile-share-link"
                    value={share.link}
                  />
                  <div className="mobile-share-actions">
                    {canShare && (
                      <button type="button" className="btn btn-primary" onClick={handleShare}>
                        Share…
                      </button>
                    )}
                    <button type="button" className={`btn ${canShare ? 'btn-secondary' : 'btn-primary'}`} onClick={handleCopy}>
                      Copy
                    </button>
                  </div>
                  {copyNote === 'auto-copied' && <p className="mobile-copy-ok">✓ Link copied</p>}
                  {copyNote === 'copied' && <p className="mobile-copy-ok">✓ Copied</p>}
                  {copyNote === 'tap-copy' && <p>Tap Copy to copy the link.</p>}
                  {copyNote === 'copy-failed' && (
                    <p role="alert">Couldn't copy — press and hold the link to copy it.</p>
                  )}
                  {share.shortenFailed && <p>Couldn't shorten link — showing full link</p>}
                </>
              )}
            </>
          )}
        </div>
      </section>

      {playlist.length > 0 && (
        <section className="mobile-step">
          <h2 className="mobile-step-label">Videos (optional trim)</h2>
          <ol className="mobile-clip-list">
            {playlist.map((clip, index) => (
              <ClipRow
                key={clip.id}
                index={index}
                clip={clip}
                meta={metadata[clip.videoId]}
                isOpen={openClipId === clip.id}
                isLast={index === playlist.length - 1}
                onToggle={() => setOpenClipId((current) => (current === clip.id ? null : clip.id))}
                onUpdateClip={onUpdateClip}
                onDeleteClip={onDeleteClip}
                onMoveClip={onMoveClip}
              />
            ))}
          </ol>
        </section>
      )}
    </div>
  )
}
