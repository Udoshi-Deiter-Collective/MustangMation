import type { Shot } from './model';

export function clipRange(shot: Pick<Shot,'start'|'clipEnd'>, sourceDuration:number) {
  const duration=Math.min(3600,sourceDuration);
  const start=Math.min(shot.start,Math.max(0,duration-.1));
  const end=Math.min(duration,Math.max(start+.1,shot.clipEnd ?? duration));
  return {duration,start,end,length:end-start};
}

export function clipTime(shot:Shot,duration:number,elapsed:number){
  const {start,length}=clipRange(shot,duration);
  return start + Math.max(0,elapsed) % length;
}

// Decode just the portion the scene will use. Use original media timestamps to
// keep intentional silent lead-ins, also when the scene starts mid-recording.
export async function clipAudio(source:Blob,ctx:OfflineAudioContext,range:ReturnType<typeof clipRange>,limit:number,signal:AbortSignal) {
  const { Input, BlobSource, MP4, WEBM, AudioBufferSink }=await import('mediabunny');
  const input=new Input({source:new BlobSource(source),formats:[MP4,WEBM]});
  const end=Math.min(range.end,range.start+limit);
  try {
    const track=await input.getPrimaryAudioTrack();
    if(!track) throw new Error('This clip has no audio track. Turn off original clip audio or choose another clip.');
    if(!await track.canDecode()) throw new Error('The browser cannot decode this clip’s audio. Mute it or upload the audio separately.');
    const sink=new AudioBufferSink(track);
    let output:AudioBuffer|undefined;
    let written=0;
    for await (const {buffer,timestamp} of sink.buffers(Math.max(0,range.start-.25),end)) {
      signal.throwIfAborted();
      const rate=buffer.sampleRate;
      const from=Math.max(0,Math.round((range.start-timestamp)*rate));
      if (from>=buffer.length) continue;
      output ??=ctx.createBuffer(Math.min(2,buffer.numberOfChannels), Math.max(1,Math.round((end-range.start)*rate)),rate);
      if(output.sampleRate!==rate) throw new Error('The clip changes sample rate. Upload a separate audio file.');
      // A WebM container may round consecutive sample timestamps to milliseconds.
      const at=Math.max(0,Math.round((timestamp-range.start)*rate));
      const offset=written && Math.abs(at-written)<=rate*.0015 ? written : at;
      const count=Math.min(buffer.length-from,output.length-offset);
      if(count<=0) break;
      for(let channel=0;channel<output.numberOfChannels;channel++){
        output.getChannelData(channel).set(buffer.getChannelData(Math.min(channel,buffer.numberOfChannels-1)).subarray(from,from+count),offset);
      }
      written=offset+count;
    }
    if(!output) throw new Error('The trimmed section contains no audio. Adjust the clip trim or turn off original clip audio.');
    return output;
  } finally {
    input.dispose();
  }
}
