'use client'

import { useState, useRef, useEffect } from 'react'

type FilterKey = 'borough' | 'day'
type Filters = Record<FilterKey, string | null>

interface Props {
  filters: Filters
  boroughs: string[]
  onToggleFilter: (key: FilterKey, val: string) => void
}

const DAYS = ['Mon','Tue','Wed','Thu','Fri','Sat','Sun']
const FULL_DAYS: Record<string, string> = {
  Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday',
  Thu: 'Thursday', Fri: 'Friday', Sat: 'Saturday', Sun: 'Sunday'
}

function Dropdown({
  label, isOpen, hasActive, onToggle, children
}: {
  label: string
  isOpen: boolean
  hasActive: boolean
  onToggle: () => void
  children: React.ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        if (isOpen) onToggle()
      }
    }
    document.addEventListener('mousedown', handleClick)
    return () => document.removeEventListener('mousedown', handleClick)
  }, [isOpen, onToggle])

  const active = isOpen || hasActive

  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <button
        onClick={onToggle}
        style={{
          background: active ? '#111' : 'white',
          color: active ? 'white' : '#111',
          border: `1.5px solid ${active ? '#111' : '#e0e0e0'}`,
          borderRadius: 20, padding: '10px 18px',
          fontSize: 14, fontWeight: 500, cursor: 'pointer',
          display: 'flex', alignItems: 'center', gap: 6, whiteSpace: 'nowrap'
        }}>
        {label}
        <svg width="10" height="6" viewBox="0 0 10 6" fill="none"
          stroke={active ? 'white' : '#111'} strokeWidth="1.5">
          <path d={isOpen ? 'M1 5l4-4 4 4' : 'M1 1l4 4 4-4'}/>
        </svg>
      </button>

      {isOpen && (
        <div style={{
          position: 'absolute', top: 'calc(100% + 10px)', left: 0,
          background: 'white', borderRadius: 16,
          border: '0.5px solid #e0e0e0',
          padding: '18px 20px', zIndex: 50, minWidth: 260,
          boxShadow: '0 4px 24px rgba(0,0,0,0.10)'
        }}>
          {children}
        </div>
      )}
    </div>
  )
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <div style={{
      fontSize: 11, fontWeight: 500, color: '#999',
      textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 10
    }}>
      {children}
    </div>
  )
}

function PillGrid({ items, selected, onSelect }: {
  items: string[]
  selected: string | null
  onSelect: (val: string) => void
}) {
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
      {items.map(item => (
        <button key={item} onClick={() => onSelect(item)} style={{
          padding: '8px 16px', borderRadius: 20, fontSize: 13,
          cursor: 'pointer', border: '1.5px solid',
          borderColor: selected === item ? '#111' : '#e0e0e0',
          background: selected === item ? '#111' : 'white',
          color: selected === item ? 'white' : '#111',
          fontWeight: selected === item ? 500 : 400,
        }}>
          {item}
        </button>
      ))}
    </div>
  )
}

export default function FilterBar({
  filters, boroughs, onToggleFilter
}: Props) {
  const [open, setOpen] = useState<'day' | 'location' | null>(null)

  const toggle = (panel: 'day' | 'location') =>
    setOpen(o => o === panel ? null : panel)

  return (
    <div style={{
      position: 'fixed', top: 64, left: '50%', transform: 'translateX(-50%)',
      display: 'flex', gap: 8, zIndex: 10, alignItems: 'flex-end'
    }}>

      {/* Day */}
      <Dropdown
        label="Day"
        isOpen={open === 'day'}
        hasActive={!!filters.day}
        onToggle={() => toggle('day')}
      >
        <SectionLabel>Day of week</SectionLabel>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7,1fr)', gap: 5 }}>
          {DAYS.map(d => (
            <button key={d}
              onClick={() => onToggleFilter('day', FULL_DAYS[d])}
              style={{
                borderRadius: 8, padding: '8px 0', fontSize: 12, textAlign: 'center',
                cursor: 'pointer', border: '1.5px solid',
                borderColor: filters.day === FULL_DAYS[d] ? '#111' : '#e0e0e0',
                background: filters.day === FULL_DAYS[d] ? '#111' : 'white',
                color: filters.day === FULL_DAYS[d] ? 'white' : '#111',
              }}>
              {d}
            </button>
          ))}
        </div>
      </Dropdown>

      {/* Location */}
      <Dropdown
        label="Location"
        isOpen={open === 'location'}
        hasActive={!!filters.borough}
        onToggle={() => toggle('location')}
      >
        <SectionLabel>Borough</SectionLabel>
        <PillGrid
          items={boroughs}
          selected={filters.borough}
          onSelect={val => onToggleFilter('borough', val)}
        />
      </Dropdown>
    </div>
  )
}
