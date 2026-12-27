import { useState } from 'react'
import ResourcesTab from './ResourcesTab.jsx'
import Training from './Training.jsx'

const SECTIONS = [
  ['training', 'Training'],
  ['library', 'Videos & guides']
]

export default function ResourcesHome({ session, toast, canLibrary, canTrain }) {
  const [section, setSection] = useState(canTrain ? 'training' : 'library')

  return (
    <>
      {canLibrary && canTrain && (
        <div className="tc-tabs" style={{ marginBottom: 12, maxWidth: 760 }}>
          {SECTIONS.map(([key, label]) => (
            <button key={key} type="button" className={`tc-tab${section === key ? ' active' : ''}`} onClick={() => setSection(key)}>
              {label}
            </button>
          ))}
        </div>
      )}
      {section === 'training' && canTrain ? <Training session={session} toast={toast} /> : <ResourcesTab session={session} toast={toast} />}
    </>
  )
}
