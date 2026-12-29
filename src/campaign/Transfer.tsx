import { useContext, useEffect, useState } from 'react';
import { Check, Download, FolderOpen, Upload } from 'lucide-react';
import { type Campaign, FORMATS, kindName } from './model';
import { assetSize, ErrorLine, FileButton, Modal, Note, Spinner, useTask } from './common';
import { saveFile } from './export';
import { packageCampaign, readCampaign, restoreCampaign, type EditableFile } from './portable';
import { DraftTransfer, useCreative } from './studio';

export function SaveGuest({ campaign }: { campaign: Campaign }) {
  const { client, library } = useCreative();
  const access = useContext(DraftTransfer);
  const { run, error, busy } = useTask();
  const [open, setOpen] = useState(false);
  if (!access || client.signedIn) return null;
  const proceed = (signIn: boolean) =>
    run(async () => {
      const file = await packageCampaign(campaign, library.assets, client);
      if (signIn) access.continueWith(file);
      else saveFile(file, file.name);
    });
  return (
    <>
      <button className="vc-btn" type="button" onClick={() => setOpen(true)}>
        Save to account
      </button>
      {open && (
        <Modal title="Keep this campaign" onClose={() => setOpen(false)} locked={busy}>
          <div className="vc-stack">
            <p>
              Sign in with your email to open a copy of “{campaign.title}” in your private workspace. You’ll confirm the
              account before any upload.
            </p>
            <Note>
              Only this design and its media will follow you. Download an editable file first if you use single sign-on,
              need to refresh, or want to keep other guest work.
            </Note>
            <ErrorLine text={error} />
            <button type="button" className="vc-btn vc-primary" disabled={busy} onClick={() => void proceed(true)}>
              {busy ? <Spinner /> : <Upload size={16} />}Continue to sign in
            </button>
            <button type="button" className="vc-btn" disabled={busy} onClick={() => void proceed(false)}>
              <Download size={16} />
              Download editable file
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}

function ImportDialog({ file, close, guest }: { file: File; close: () => void; guest?: boolean }) {
  const { client, addAsset, saved, open, production, toast } = useCreative();
  const [draft, setDraft] = useState<EditableFile>();
  const [count, setCount] = useState(0);
  const { busy, error, run } = useTask();
  useEffect(() => {
    void run(async () => setDraft(await readCampaign(file)));
  }, [file]);
  const importFile = () =>
    run(async () => {
      if (!draft) return;
      setCount(0);
      const result = await restoreCampaign(draft, client, setCount);
      result.assets.forEach(addAsset);
      saved(result.saved);
      close();
      open(result.saved);
      toast(client.signedIn ? 'Saved as a new private draft.' : 'Opened a new draft in this tab.');
    });
  const c = draft?.campaign;
  return (
    <Modal title={guest ? 'Save to this account?' : 'Open an editable campaign'} onClose={close} locked={busy}>
      <div className="vc-stack">
        {draft && c && (
          <>
            <h3>{c.title || 'Untitled campaign'}</h3>
            <p>
              {kindName[c.kind]} · {FORMATS[c.format].ratio} · {c.variants.length} variants · {draft.files.size} media
              files · {assetSize({ bytes: draft.size })}
            </p>
            <Note>
              {production ? (
                <>
                  A new draft and its media will be saved to <strong>{production.user.email}</strong>.{' '}
                </>
              ) : (
                'This draft stays in this tab until you refresh or leave. '
              )}
              Your existing work stays intact. Approval and release settings start fresh.
            </Note>
          </>
        )}
        {busy && (
          <Spinner label={draft ? 'Importing media · ' + count + ' / ' + draft.files.size : 'Reading campaign…'} />
        )}
        <ErrorLine text={error} />
        {!!draft && (
          <button type="button" className="vc-btn vc-primary" disabled={busy} onClick={() => void importFile()}>
            <Check size={15} />
            {guest ? 'Save to my account' : 'Open as new draft'}
          </button>
        )}
        {guest && (
          <button type="button" className="vc-btn" disabled={busy} onClick={() => saveFile(file, file.name)}>
            <Download size={15} />
            Download editable file
          </button>
        )}
        <button type="button" className="vc-btn" onClick={close} disabled={busy}>
          Cancel
        </button>
      </div>
    </Modal>
  );
}

export function GuestImport() {
  const access = useContext(DraftTransfer);
  const { client } = useCreative();
  return access?.file && client.signedIn ? <ImportDialog file={access.file} close={access.clear} guest /> : null;
}

export function OpenCampaignFile() {
  const [file, setFile] = useState<File>();
  return (
    <>
      <FileButton label="Open .verio file" accept=".verio" onFiles={([file]) => setFile(file)}>
        <FolderOpen size={16} />
        Open .verio file
      </FileButton>
      {file && <ImportDialog file={file} close={() => setFile(undefined)} />}
    </>
  );
}
