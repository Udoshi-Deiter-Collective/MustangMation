export function ConceptFilm({ startTime = 0 }: { startTime?: number }) {
  return (
    <video
      aria-label="One String, a concept film"
      controls
      autoPlay
      playsInline
      onLoadedMetadata={event => { event.currentTarget.currentTime = startTime; }}
      src="/overview/one-string.mp4"
    >
      <track kind="captions" src="/overview/one-string.vtt" srcLang="en" label="English" />
    </video>
  );
}
