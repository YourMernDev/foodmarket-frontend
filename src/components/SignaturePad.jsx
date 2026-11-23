import { useEffect, useImperativeHandle, useRef, forwardRef } from 'react'

// Finger / mouse signature box. ref.current.toDataURL() → PNG data URL, or '' when empty.
const SignaturePad = forwardRef(function SignaturePad({ onChange }, ref) {
  const canvasRef = useRef(null)
  const drawing = useRef(false)
  const hasInk = useRef(false)

  function setup() {
    const c = canvasRef.current
    if (!c) return
    const rect = c.getBoundingClientRect()
    const ratio = Math.min(window.devicePixelRatio || 1, 2)
    c.width = Math.round(rect.width * ratio)
    c.height = Math.round(rect.height * ratio)
    const ctx = c.getContext('2d')
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
    ctx.lineWidth = 2.4
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.strokeStyle = '#0b1f3a'
    hasInk.current = false
    onChange?.(false)
  }

  useEffect(() => {
    setup()
    // Resizing clears the canvas, so only re-set up when the width really changes (not on scroll).
    let lastW = canvasRef.current?.getBoundingClientRect().width
    const onResize = () => {
      const w = canvasRef.current?.getBoundingClientRect().width
      if (w && w !== lastW) { lastW = w; setup() }
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  useImperativeHandle(ref, () => ({
    clear: setup,
    toDataURL: () => (hasInk.current ? canvasRef.current.toDataURL('image/png') : ''),
  }))

  const pos = e => {
    const r = canvasRef.current.getBoundingClientRect()
    return [e.clientX - r.left, e.clientY - r.top]
  }
  const down = e => {
    e.preventDefault()
    canvasRef.current.setPointerCapture?.(e.pointerId)
    drawing.current = true
    const ctx = canvasRef.current.getContext('2d')
    const [x, y] = pos(e)
    ctx.beginPath()
    ctx.moveTo(x, y)
    ctx.lineTo(x + 0.1, y + 0.1)
    ctx.stroke()
  }
  const move = e => {
    if (!drawing.current) return
    e.preventDefault()
    const ctx = canvasRef.current.getContext('2d')
    const [x, y] = pos(e)
    ctx.lineTo(x, y)
    ctx.stroke()
    if (!hasInk.current) { hasInk.current = true; onChange?.(true) }
  }
  const up = () => { drawing.current = false }

  return (
    <canvas
      ref={canvasRef}
      className="ef-sig-canvas"
      aria-label="Signature box — draw your signature"
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      onPointerLeave={up}
    />
  )
})

export default SignaturePad
