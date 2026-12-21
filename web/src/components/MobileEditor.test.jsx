import '@testing-library/jest-dom/vitest'
import { useState } from 'react'
import { render, screen, fireEvent, act, within } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import MobileEditor from './MobileEditor.jsx'
import { shortenUrl } from '../lib/urlShortener.js'
import { fetchVideoMetadata, fetchPlaylistVideoIds } from '../lib/youtubeApi.js'
import { withClipIds } from '../lib/clipIds.js'
import { calculateTotalSeconds } from '../lib/time.js'

vi.mock('../lib/urlShortener.js', () => ({ shortenUrl: vi.fn() }))
vi.mock('../lib/youtubeApi.js', () => ({ fetchVideoMetadata: vi.fn(), fetchPlaylistVideoIds: vi.fn() }))

const SHORT_URL = 'http://go.apexarkai.com/AbCd1234'
const PLAYLIST_URL = 'https://m.youtube.com/playlist?list=PLabc123&si=xyz'
const METADATA = {
  aaaaaaaaaaa: { title: 'First video', thumbnail: '', durationSeconds: 120, embeddable: true },
  bbbbbbbbbbb: { title: 'Second video', thumbnail: '', durationSeconds: 300, embeddable: true },
}

// Stands in for App: owns the playlist and passes MobileEditor the same handlers.
function Harness({ initial = [], onUpdateClip, onDeleteClip, onMoveClip }) {
  const [playlist, setPlaylist] = useState(() => withClipIds(initial))
  const [metadata, setMetadata] = useState({})
  return (
    <MobileEditor
      playlist={playlist}
      metadata={metadata}
      totalSeconds={calculateTotalSeconds(playlist)}
      apiKey="key"
      onAddClips={(clips, meta) => {
        setPlaylist((current) => [...current, ...withClipIds(clips)])
        setMetadata((current) => ({ ...current, ...meta }))
      }}
      onLoadPlaylist={(clips, meta) => {
        setPlaylist(withClipIds(clips))
        setMetadata((current) => ({ ...current, ...meta }))
      }}
      onUpdateClip={(index, changes) => {
        onUpdateClip?.(index, changes)
        setPlaylist((current) => current.map((clip, i) => (i === index ? { ...clip, ...changes } : clip)))
      }}
      onDeleteClip={onDeleteClip ?? (() => {})}
      onMoveClip={onMoveClip ?? (() => {})}
    />
  )
}

// jsdom has no ClipboardItem; this one keeps what it was given.
class FakeClipboardItem {
  constructor(items) {
    this.items = items
  }
}

// jsdom's Blob has no .text().
function readBlob(blob) {
  return new Promise((resolve) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.readAsText(blob)
  })
}

let clipboardText
function installClipboard({ write = true, writeText = true } = {}) {
  clipboardText = undefined
  const clipboard = {}
  if (write) {
    clipboard.write = vi.fn(async ([item]) => {
      const blob = await item.items['text/plain']
      clipboardText = await readBlob(blob)
    })
  }
  if (writeText) {
    clipboard.writeText = vi.fn(async (text) => {
      clipboardText = text
    })
  }
  Object.defineProperty(navigator, 'clipboard', { value: clipboard, configurable: true })
}

async function loadPlaylist(url = PLAYLIST_URL) {
  fireEvent.change(screen.getByLabelText('YouTube link'), { target: { value: url } })
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
  })
}

async function flush() {
  await act(async () => {})
}

describe('MobileEditor', () => {
  beforeEach(() => {
    vi.stubGlobal('ClipboardItem', FakeClipboardItem)
    installClipboard()
    document.execCommand = vi.fn(() => false)
    Object.defineProperty(navigator, 'share', { value: undefined, configurable: true })
    shortenUrl.mockReset().mockResolvedValue(SHORT_URL)
    fetchPlaylistVideoIds.mockReset().mockResolvedValue(['aaaaaaaaaaa', 'bbbbbbbbbbb'])
    fetchVideoMetadata.mockReset().mockResolvedValue(METADATA)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  describe('share card', () => {
    it('asks for a playlist when the playlist is empty', () => {
      render(<Harness />)
      expect(screen.getByText(/paste a playlist above/i)).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /share link/i })).not.toBeInTheDocument()
    })

    it('does not make a link on its own for a saved playlist, but offers a button', () => {
      render(<Harness initial={[{ videoId: 'aaaaaaaaaaa', start: 0, end: 120 }]} />)
      expect(screen.getByRole('button', { name: 'Get share link' })).toBeInTheDocument()
      expect(shortenUrl).not.toHaveBeenCalled()
    })

    it('shows the video count and total time', async () => {
      render(<Harness />)
      await loadPlaylist()
      expect(screen.getByText('2 videos · 7:00')).toBeInTheDocument()
    })

    it('makes the link right after a playlist loads and copies it automatically', async () => {
      render(<Harness />)
      await loadPlaylist()
      await flush()

      expect(screen.getByLabelText('Share link')).toHaveValue(SHORT_URL)
      expect(navigator.clipboard.write).toHaveBeenCalledTimes(1)
      expect(clipboardText).toBe(SHORT_URL)
      expect(screen.getByText('✓ Link copied')).toBeInTheDocument()
    })

    it('starts the clipboard write during the Add tap, before the link exists', async () => {
      let resolveIds
      fetchPlaylistVideoIds.mockReturnValue(new Promise((resolve) => (resolveIds = resolve)))
      render(<Harness />)

      await loadPlaylist()

      // iOS only allows clipboard writes inside the tap itself.
      expect(navigator.clipboard.write).toHaveBeenCalledTimes(1)
      expect(clipboardText).toBeUndefined()

      await act(async () => resolveIds(['aaaaaaaaaaa']))
      await flush()
      expect(clipboardText).toBe(SHORT_URL)
    })

    it('also auto-copies after adding a single video', async () => {
      render(<Harness />)
      await loadPlaylist('https://youtu.be/aaaaaaaaaaa?si=abc')
      await flush()
      expect(clipboardText).toBe(SHORT_URL)
    })

    it('leaves the clipboard alone for a link that is not YouTube', async () => {
      render(<Harness />)
      await loadPlaylist('https://example.com/nope')
      expect(navigator.clipboard.write).not.toHaveBeenCalled()
      expect(screen.getByRole('alert')).toHaveTextContent(/valid youtube/i)
    })

    it('leaves the clipboard alone when the playlist fails to load', async () => {
      fetchPlaylistVideoIds.mockRejectedValue(new Error('YouTube Data API error: 403'))
      render(<Harness />)
      await loadPlaylist()
      await flush()

      expect(clipboardText).toBeUndefined()
      expect(screen.queryByText('✓ Link copied')).not.toBeInTheDocument()
      expect(screen.getByRole('alert')).toHaveTextContent(/could not fetch/i)
    })

    it('tells the user to tap Copy when auto-copy is not supported', async () => {
      vi.stubGlobal('ClipboardItem', undefined)
      render(<Harness />)
      await loadPlaylist()
      await flush()

      expect(screen.getByLabelText('Share link')).toHaveValue(SHORT_URL)
      expect(screen.getByText(/tap copy to copy the link/i)).toBeInTheDocument()
      expect(screen.queryByText('✓ Link copied')).not.toBeInTheDocument()
    })

    it('tells the user to tap Copy when the browser refuses auto-copy', async () => {
      navigator.clipboard.write = vi.fn().mockRejectedValue(new Error('NotAllowedError'))
      render(<Harness />)
      await loadPlaylist()
      await flush()

      expect(screen.getByText(/tap copy to copy the link/i)).toBeInTheDocument()
      expect(screen.queryByText('✓ Link copied')).not.toBeInTheDocument()
    })

    it('makes and copies the link from the Get share link button', async () => {
      render(<Harness initial={[{ videoId: 'aaaaaaaaaaa', start: 0, end: 120 }]} />)
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Get share link' }))
      })
      await flush()

      expect(screen.getByLabelText('Share link')).toHaveValue(SHORT_URL)
      expect(clipboardText).toBe(SHORT_URL)
    })

    it('falls back to the full link when shortening fails', async () => {
      shortenUrl.mockResolvedValue(null)
      render(<Harness />)
      await loadPlaylist()
      await flush()

      expect(screen.getByLabelText('Share link').value).toMatch(/\?playlist=/)
      expect(screen.getByText(/couldn.t shorten link/i)).toBeInTheDocument()
    })

    it('falls back to the full link when the shortener takes longer than 10 seconds', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      shortenUrl.mockReturnValue(new Promise(() => {}))
      render(<Harness />)
      await loadPlaylist()
      expect(screen.getByText(/making link/i)).toBeInTheDocument()

      await act(async () => {
        vi.advanceTimersByTime(10_000)
      })
      await flush()

      expect(screen.getByLabelText('Share link').value).toMatch(/\?playlist=/)
      await vi.waitFor(() => expect(clipboardText).toMatch(/\?playlist=/))
    })

    it('hides the link and offers Update share link after the playlist changes', async () => {
      render(<Harness />)
      await loadPlaylist()
      await flush()

      fireEvent.click(screen.getByRole('button', { name: /First video/ }))
      fireEvent.click(screen.getByRole('button', { name: 'Reset Start time' }))
      fireEvent.change(screen.getByLabelText('Start minutes'), { target: { value: '1' } })

      expect(screen.queryByLabelText('Share link')).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Update share link' })).toBeInTheDocument()
    })

    it('drops a link that finishes after the playlist changed', async () => {
      let resolveShort
      shortenUrl.mockReturnValue(new Promise((resolve) => (resolveShort = resolve)))
      render(<Harness />)
      await loadPlaylist()

      fireEvent.click(screen.getByRole('button', { name: /First video/ }))
      fireEvent.change(screen.getByLabelText('Start minutes'), { target: { value: '1' } })
      await act(async () => resolveShort(SHORT_URL))
      await flush()

      expect(screen.queryByLabelText('Share link')).not.toBeInTheDocument()
      expect(clipboardText).toBeUndefined()
    })

    it('refuses a playlist that cannot be shared', async () => {
      render(<Harness initial={[{ videoId: 'aaaaaaaaaaa', start: 0, end: 90000 }]} />)
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Get share link' }))
      })
      expect(screen.getByRole('alert')).toHaveTextContent(/can't be shared/i)
      expect(shortenUrl).not.toHaveBeenCalled()
    })
  })

  describe('Copy button', () => {
    async function readyLink() {
      render(<Harness />)
      await loadPlaylist()
      await flush()
      clipboardText = 'something else'
    }

    it('copies the link again', async () => {
      await readyLink()
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
      })
      expect(clipboardText).toBe(SHORT_URL)
      expect(screen.getByText('✓ Copied')).toBeInTheDocument()
    })

    it('falls back to selecting the link when the clipboard API is missing', async () => {
      await readyLink()
      Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
      document.execCommand = vi.fn(() => true)

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
      })

      expect(document.execCommand).toHaveBeenCalledWith('copy')
      expect(screen.getByText('✓ Copied')).toBeInTheDocument()
    })

    it('falls back to selecting the link when the clipboard API refuses', async () => {
      await readyLink()
      navigator.clipboard.writeText = vi.fn().mockRejectedValue(new Error('NotAllowedError'))
      document.execCommand = vi.fn(() => true)

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
      })

      expect(document.execCommand).toHaveBeenCalledWith('copy')
      expect(screen.getByText('✓ Copied')).toBeInTheDocument()
    })

    it('explains how to copy by hand when every way fails', async () => {
      await readyLink()
      navigator.clipboard.writeText = vi.fn().mockRejectedValue(new Error('NotAllowedError'))

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
      })

      expect(screen.getByRole('alert')).toHaveTextContent(/press and hold the link/i)
    })
  })

  describe('Share button', () => {
    it('is hidden when the browser cannot share', async () => {
      render(<Harness />)
      await loadPlaylist()
      await flush()
      expect(screen.queryByRole('button', { name: 'Share…' })).not.toBeInTheDocument()
    })

    it('opens the share sheet with the link', async () => {
      const share = vi.fn().mockResolvedValue(undefined)
      Object.defineProperty(navigator, 'share', { value: share, configurable: true })
      render(<Harness />)
      await loadPlaylist()
      await flush()

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Share…' }))
      })
      expect(share).toHaveBeenCalledWith({ url: SHORT_URL })
    })

    it('ignores the user cancelling the share sheet', async () => {
      const abort = Object.assign(new Error('cancelled'), { name: 'AbortError' })
      Object.defineProperty(navigator, 'share', { value: vi.fn().mockRejectedValue(abort), configurable: true })
      render(<Harness />)
      await loadPlaylist()
      await flush()

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Share…' }))
      })
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    })
  })

  describe('video list', () => {
    const initial = [
      { videoId: 'aaaaaaaaaaa', start: 0, end: 120 },
      { videoId: 'bbbbbbbbbbb', start: 30, end: 300 },
    ]

    it('shows one compact row per clip with its length', () => {
      render(<Harness initial={initial} />)
      const rows = screen.getAllByRole('listitem')
      expect(rows).toHaveLength(2)
      expect(rows[1]).toHaveTextContent('4:30')
      expect(screen.queryByLabelText('Start minutes')).not.toBeInTheDocument()
    })

    it('opens one row at a time to trim it', () => {
      render(<Harness initial={initial} />)
      const [first, second] = screen.getAllByRole('button', { name: /aaaaaaaaaaa|bbbbbbbbbbb/ })

      fireEvent.click(first)
      expect(first).toHaveAttribute('aria-expanded', 'true')
      expect(screen.getAllByLabelText('Start minutes')).toHaveLength(1)

      fireEvent.click(second)
      expect(first).toHaveAttribute('aria-expanded', 'false')
      expect(second).toHaveAttribute('aria-expanded', 'true')
      expect(screen.getAllByLabelText('Start minutes')).toHaveLength(1)
    })

    it('updates, moves and deletes the open clip through the handlers', () => {
      const onUpdateClip = vi.fn()
      const onMoveClip = vi.fn()
      const onDeleteClip = vi.fn()
      render(<Harness initial={initial} onUpdateClip={onUpdateClip} onMoveClip={onMoveClip} onDeleteClip={onDeleteClip} />)

      fireEvent.click(screen.getAllByRole('listitem')[1].querySelector('button'))
      const details = within(screen.getAllByRole('listitem')[1])
      fireEvent.change(details.getByLabelText('End minutes'), { target: { value: '3' } })
      fireEvent.click(details.getByRole('button', { name: /Move up/ }))
      fireEvent.click(details.getByRole('button', { name: 'Delete' }))

      expect(onUpdateClip).toHaveBeenCalledWith(1, { start: 30, end: 180 })
      expect(onMoveClip).toHaveBeenCalledWith(1, -1)
      expect(onDeleteClip).toHaveBeenCalledWith(1)
    })

    it('flags a clip that cannot be played', () => {
      render(<Harness initial={initial} />)
      // Metadata comes from a load; simulate one with an unavailable video.
      fetchPlaylistVideoIds.mockResolvedValue(['aaaaaaaaaaa'])
      fetchVideoMetadata.mockResolvedValue({ aaaaaaaaaaa: { unavailable: true } })
      return loadPlaylist().then(() => {
        expect(screen.getByRole('img', { name: /not found or private/i })).toBeInTheDocument()
      })
    })
  })
})
