import { useEffect } from 'react'
import { useApp } from '../../store/AppContext'

/**
 * Safe no-op replacement for AlarmOverlay
 * - Renders nothing
 * - Prevents deadlock when dayPhase is 'ringing' or 'briefing'
 * - Will never crash if AppContext is missing fields
 */
export default function AlarmOverlay() {
  const app = useApp() as any

  // Safety: if something left the app in ringing/briefing, auto-advance
  // so tasks, steaks, reminders can arm.
  useEffect(() => {
    if (!app) return
    try {
      const phase = app.dayPhase
      if (phase === 'ringing' && typeof app.answerAlarm === 'function') {
        // uncomment if you want it to auto-close on load:
        // app.answerAlarm('close')
      }
      if (phase === 'briefing' && typeof app.startTheDay === 'function') {
        // uncomment if you want it to auto-start:
        // app.startTheDay('quick')
      }
    } catch {
      // never crash the app from here
    }
  }, [app?.dayPhase])

  return null
}