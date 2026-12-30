import { useState } from 'react';
import { ArrowRight, BookOpen, Clapperboard, Download, Layers, ListOrdered } from 'lucide-react';
import { Modal } from '../campaign/common';
import { guides } from '../data/guides';

interface OnboardingModalProps {
  open: boolean;
  onClose: () => void;
  onOpenCampaigns: () => void;
  onOpenPillarsAdmin: () => void;
  onOpenTopics: () => void;
  onOpenPlaybook: () => void;
}

const steps = [
  [
    'Build your brief',
    'Start in Campaigns with a product photo, a link or a few lines. Choose Script & storyboard to send the brief here. You can also add a topic directly in The List.',
  ],
  [
    'Review the script',
    'Set the audience, duration and supporting facts. Add references you have permission to use. Check the wording and citations before approving.',
  ],
  [
    'Plan the scenes',
    'Inspect the panels, change the action and timing, then approve the storyboard. A new edit may need a fresh approval.',
  ],
  [
    'Finish a video',
    'Choose narration and captions, render the master and check its file report. For a finished MP4, start with Upload video.',
  ],
  [
    'Choose destinations',
    'Review the account, audience and copy on each channel. Publish or schedule only after the final check. Use the receipts to confirm what went out.',
  ],
] as const;

export function GuideDownloads() {
  return (
    <div className="vc-guide-downloads">
      {guides.map((guide) => (
        <a key={guide.filename} href={'/api/docs/' + guide.filename} download={guide.filename}>
          <Download size={17} aria-hidden="true" />
          <span>
            <b>{guide.title}</b>
            <small>{guide.detail}</small>
          </span>
          <small>PDF</small>
        </a>
      ))}
    </div>
  );
}

function Welcome({ onClose, onOpenCampaigns, onOpenPillarsAdmin, onOpenTopics, onOpenPlaybook }: OnboardingModalProps) {
  const [section, setSection] = useState('Start here');
  const rows = [
    {
      icon: Layers,
      title: 'Campaign workspace',
      text: 'Make stills, animations or video ads. Export different sizes or send a signed-off short to the Publisher.',
      action: onOpenCampaigns,
    },
    {
      icon: Clapperboard,
      title: 'Video production',
      text: 'Work from a brief through script, storyboard, voiceover and final file checks. Open The List to choose a project.',
      action: onOpenTopics,
    },
    {
      icon: ListOrdered,
      title: 'Organize topics',
      text: 'Group your queue into pillars or import a list from a file. Existing projects stay in your account.',
      action: onOpenPillarsAdmin,
    },
    {
      icon: BookOpen,
      title: 'Playbook & QA rules',
      text: 'Read the production checks and learn when a change requires a new render or review.',
      action: onOpenPlaybook,
    },
  ];
  return (
    <div className="vc vc-onboarding" data-testid="onboarding-modal">
      <Modal title="Welcome to Verio Forge" wide onClose={onClose}>
        <div className="vc-stack">
          <div className="vc-inline">
            <img width="28" height="28" src="/brand/mark.svg" alt="" />
            <div className="vc-group" role="group" aria-label="Onboarding guide sections">
              {['Start here', 'Make a video', 'Guides'].map((name) => (
                <button type="button" key={name} aria-pressed={section === name} onClick={() => setSection(name)}>
                  {name}
                </button>
              ))}
            </div>
          </div>
          {section === 'Start here' ? (
            <>
              <p>Choose a workspace. You can switch between campaigns and production from the sidebar.</p>
              <div className="vc-two">
                {rows.map(({ icon: Icon, title, text, action }) => (
                  <button type="button" key={title} className="vc-welcome-card" onClick={action}>
                    <Icon size={22} />
                    <b>
                      {title} <ArrowRight size={15} />
                    </b>
                    <span>{text}</span>
                  </button>
                ))}
              </div>
            </>
          ) : section === 'Make a video' ? (
            <ol className="vc-welcome-steps">
              {steps.map(([title, body]) => (
                <li key={title}>
                  <b>{title}</b>
                  <p>{body}</p>
                </li>
              ))}
            </ol>
          ) : (
            <>
              <p>Download a guide to keep beside your workspace. An administrator manages service connections.</p>
              <GuideDownloads />
            </>
          )}
          <div className="vc-row">
            <small>Reopen this guide from the production header.</small>
            <button type="button" className="vc-btn vc-primary" onClick={onClose}>
              Continue to production
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

export function OnboardingModal(props: OnboardingModalProps) {
  return props.open ? <Welcome {...props} /> : null;
}
