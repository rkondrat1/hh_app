'use client'

import { useMapsLibrary } from '@vis.gl/react-google-maps'
import { useEffect, useRef, useState } from 'react'

interface Props {
  value?: string
  highlightEmpty?: boolean
  onPlaceSelect: (place: {
    address: string
    lat: number
    lng: number
    neighborhood: string
    borough: string
  }) => void
}

export default function PlacesAutocomplete({ value, highlightEmpty, onPlaceSelect }: Props) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [autocomplete, setAutocomplete] = useState<google.maps.places.Autocomplete | null>(null)
  const places = useMapsLibrary('places')

  // Google's Autocomplete widget owns this input's value directly via the
  // DOM, so it can't be a normal controlled input — sync it imperatively
  // whenever an address arrives from elsewhere (e.g. a photo scan), as long
  // as the user isn't actively typing in it.
  useEffect(() => {
    if (inputRef.current && value && document.activeElement !== inputRef.current) {
      inputRef.current.value = value
    }
  }, [value])

  useEffect(() => {
    if (!places || !inputRef.current) return

    const ac = new places.Autocomplete(inputRef.current, {
      componentRestrictions: { country: 'us' },
      fields: ['formatted_address', 'geometry', 'address_components'],
      bounds: {
        north: 40.917577,
        south: 40.477399,
        east: -73.700272,
        west: -74.259090,
      },
      strictBounds: true,
    })

    setAutocomplete(ac)
  }, [places])

  useEffect(() => {
    if (!autocomplete) return

    autocomplete.addListener('place_changed', () => {
      const place = autocomplete.getPlace()
      if (!place.geometry?.location) return

      const components = place.address_components || []

      const neighborhood = components.find(
        c => c.types.includes('neighborhood') || c.types.includes('sublocality_level_1')
      )?.long_name || ''

      // Google returns NYC boroughs as 'sublocality' or 'locality'
      const boroughRaw = components.find(
        c => c.types.includes('sublocality') || c.types.includes('political')
      )?.long_name || ''

      // Normalize to clean borough name
      const boroughMap: Record<string, string> = {
        'Manhattan': 'Manhattan',
        'Brooklyn': 'Brooklyn',
        'Queens': 'Queens',
        'The Bronx': 'Bronx',
        'Bronx': 'Bronx',
        'Staten Island': 'Staten Island',
      }
      const borough = boroughMap[boroughRaw] || ''

      onPlaceSelect({
        address: place.formatted_address || '',
        lat: place.geometry.location.lat(),
        lng: place.geometry.location.lng(),
        neighborhood,
        borough,
      })
    })
  }, [autocomplete, onPlaceSelect])

  return (
    <div className="input-box">
      <input
        ref={inputRef}
        placeholder="Search address..."
        defaultValue={value}
        style={highlightEmpty ? { borderColor: '#E8593C', background: '#FFF7F2' } : undefined}
      />
    </div>
  )
}