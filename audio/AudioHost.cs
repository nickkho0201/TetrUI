// AudioHost — крошечный 8-битный микшер для TETRIS TUI.
// Читает WAV-файлы из папки assets/audio и команды из stdin:
//   music <имя> <громкость 0..1>   — зацикленный музыкальный трек (или none)
//   sfx   <имя> <громкость 0..1>   — наложить звуковой эффект
//   quit                            — завершиться
// Звук выводится через winmm!waveOut (PCM 44100 Гц, стерео, 16 бит).
// Сборка: scripts\build-audio.cmd (csc из .NET Framework 4.x).

using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

namespace TetrisTui
{
    internal static class AudioHost
    {
        private const int SampleRate = 44100;
        private const int Channels = 2;
        private const int FramesPerBuffer = 1024;
        private const int BufferCount = 3;
        private const uint WhdrDone = 0x00000001;

        [StructLayout(LayoutKind.Sequential)]
        private struct WaveFormatEx
        {
            public ushort wFormatTag;
            public ushort nChannels;
            public uint nSamplesPerSec;
            public uint nAvgBytesPerSec;
            public ushort nBlockAlign;
            public ushort wBitsPerSample;
            public ushort cbSize;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct WaveHdr
        {
            public IntPtr lpData;
            public uint dwBufferLength;
            public uint dwBytesRecorded;
            public IntPtr dwUser;
            public uint dwFlags;
            public uint dwLoops;
            public IntPtr lpNext;
            public IntPtr reserved;
        }

        [DllImport("winmm.dll")]
        private static extern int waveOutOpen(out IntPtr hWaveOut, uint uDeviceID, ref WaveFormatEx lpFormat, IntPtr dwCallback, IntPtr dwInstance, uint dwFlags);

        [DllImport("winmm.dll")]
        private static extern int waveOutPrepareHeader(IntPtr hwo, IntPtr pwh, uint cbwh);

        [DllImport("winmm.dll")]
        private static extern int waveOutWrite(IntPtr hwo, IntPtr pwh, uint cbwh);

        [DllImport("winmm.dll")]
        private static extern int waveOutUnprepareHeader(IntPtr hwo, IntPtr pwh, uint cbwh);

        [DllImport("winmm.dll")]
        private static extern int waveOutReset(IntPtr hwo);

        [DllImport("winmm.dll")]
        private static extern int waveOutClose(IntPtr hwo);

        private sealed class Voice
        {
            public float[] Data;
            public int Pos;
            public double Gain;
            public bool Loop;
            public string Name;

            public Voice(float[] data, string name, bool loop, double gain)
            {
                Data = data;
                Name = name;
                Loop = loop;
                Gain = gain;
            }
        }

        private sealed class OutputBuffer
        {
            public IntPtr HeaderPtr;
            public IntPtr DataPtr;
        }

        private static readonly object Sync = new object();
        private static readonly Dictionary<string, float[]> Sounds = new Dictionary<string, float[]>(StringComparer.Ordinal);
        private static readonly List<Voice> SfxVoices = new List<Voice>();
        private static Voice _music;
        private static string _musicKey;
        private static volatile bool _running = true;

        private static int Main(string[] args)
        {
            string audioDir = args.Length > 0
                ? Path.GetFullPath(args[0])
                : Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "..", "assets", "audio"));

            LoadAllWavs(audioDir);

            Thread mixer = new Thread(MixerMain);
            mixer.IsBackground = true;
            mixer.Name = "TetrisAudioMixer";
            mixer.Start();

            try
            {
                string line;
                while ((line = Console.In.ReadLine()) != null)
                {
                    string trimmed = line.Trim();
                    if (trimmed.Length == 0) continue;
                    if (trimmed == "quit" || trimmed == "exit") break;
                    HandleCommand(trimmed);
                }
            }
            catch (Exception)
            {
                // Закрытая труба — просто выходим.
            }

            _running = false;
            if (!mixer.Join(1200))
            {
                // Поток микшера не смог завершиться сам — процесс всё равно завершится.
            }
            return 0;
        }

        private static void HandleCommand(string line)
        {
            string[] parts = line.Split(new[] { ' ', '\t' }, StringSplitOptions.RemoveEmptyEntries);
            if (parts.Length < 2) return;

            string command = parts[0];
            string key = parts[1];
            double gain = 1.0;
            if (parts.Length >= 3)
            {
                double.TryParse(parts[2], NumberStyles.Float, CultureInfo.InvariantCulture, out gain);
            }
            if (gain < 0) gain = 0;
            if (gain > 2) gain = 2;

            lock (Sync)
            {
                if (command == "music")
                {
                    if (key == "none" || key == "off" || !Sounds.ContainsKey(key))
                    {
                        _music = null;
                        _musicKey = null;
                    }
                    else if (_musicKey == key && _music != null)
                    {
                        _music.Gain = gain;
                    }
                    else
                    {
                        _music = new Voice(Sounds[key], key, true, gain);
                        _musicKey = key;
                    }
                }
                else if (command == "sfx")
                {
                    float[] data;
                    if (!Sounds.TryGetValue(key, out data)) return;

                    // Один и тот же эффект не накапливаем: новый экземпляр заменяет старый.
                    for (int i = SfxVoices.Count - 1; i >= 0; i--)
                    {
                        if (SfxVoices[i].Name == key) SfxVoices.RemoveAt(i);
                    }
                    if (SfxVoices.Count >= 14) SfxVoices.RemoveAt(0);
                    SfxVoices.Add(new Voice(data, key, false, gain));
                }
            }
        }

        private static void MixerMain()
        {
            try
            {
                Thread.CurrentThread.Priority = ThreadPriority.AboveNormal;
            }
            catch (Exception)
            {
                // Не критично.
            }

            WaveFormatEx format = new WaveFormatEx();
            format.wFormatTag = 1; // PCM
            format.nChannels = Channels;
            format.nSamplesPerSec = SampleRate;
            format.wBitsPerSample = 16;
            format.nBlockAlign = (ushort)(Channels * 2);
            format.nAvgBytesPerSec = (uint)(SampleRate * format.nBlockAlign);
            format.cbSize = 0;

            IntPtr hwo;
            int rc = waveOutOpen(out hwo, 0xFFFFFFFFu, ref format, IntPtr.Zero, IntPtr.Zero, 0);
            if (rc != 0)
            {
                try
                {
                    Console.Error.WriteLine("AudioHost: waveOutOpen failed, code " + rc);
                    Console.Error.Flush();
                }
                catch (Exception) { }
                _running = false;
                return;
            }

            int byteLength = FramesPerBuffer * Channels * 2;
            int headerSize = Marshal.SizeOf(typeof(WaveHdr));
            OutputBuffer[] buffers = new OutputBuffer[BufferCount];
            byte[] scratch = new byte[byteLength];

            try
            {
                for (int i = 0; i < BufferCount; i++)
                {
                    buffers[i] = new OutputBuffer();
                    buffers[i].DataPtr = Marshal.AllocHGlobal(byteLength);
                    buffers[i].HeaderPtr = Marshal.AllocHGlobal(headerSize);

                    WaveHdr header = new WaveHdr();
                    header.lpData = buffers[i].DataPtr;
                    header.dwBufferLength = (uint)byteLength;
                    header.dwFlags = 0;
                    header.dwLoops = 0;
                    Marshal.StructureToPtr(header, buffers[i].HeaderPtr, false);
                    waveOutPrepareHeader(hwo, buffers[i].HeaderPtr, (uint)headerSize);
                }

                // Предзаполняем очередь из трёх буферов (~70 мс звука).
                for (int i = 0; i < BufferCount; i++)
                {
                    FillBuffer(buffers[i].DataPtr, scratch, FramesPerBuffer, byteLength);
                    waveOutWrite(hwo, buffers[i].HeaderPtr, (uint)headerSize);
                }

                while (_running)
                {
                    for (int i = 0; i < BufferCount && _running; i++)
                    {
                        while (_running)
                        {
                            WaveHdr header = (WaveHdr)Marshal.PtrToStructure(buffers[i].HeaderPtr, typeof(WaveHdr));
                            if ((header.dwFlags & WhdrDone) != 0) break;
                            Thread.Sleep(1);
                        }
                        if (!_running) break;
                        FillBuffer(buffers[i].DataPtr, scratch, FramesPerBuffer, byteLength);
                        waveOutWrite(hwo, buffers[i].HeaderPtr, (uint)headerSize);
                    }
                }
            }
            catch (Exception ex)
            {
                try { Console.Error.WriteLine("AudioHost mixer error: " + ex.Message); } catch (Exception) { }
            }
            finally
            {
                waveOutReset(hwo);
                for (int i = 0; i < BufferCount; i++)
                {
                    if (buffers[i] == null) continue;
                    waveOutUnprepareHeader(hwo, buffers[i].HeaderPtr, (uint)headerSize);
                    Marshal.FreeHGlobal(buffers[i].HeaderPtr);
                    Marshal.FreeHGlobal(buffers[i].DataPtr);
                }
                waveOutClose(hwo);
            }
        }

        private static void FillBuffer(IntPtr dataPtr, byte[] scratch, int frames, int byteLength)
        {
            double[] mix = new double[frames];

            lock (Sync)
            {
                if (_music != null)
                {
                    Voice m = _music;
                    float[] data = m.Data;
                    int len = data.Length;
                    int pos = m.Pos;
                    double gain = m.Gain;
                    if (len > 0)
                    {
                        for (int i = 0; i < frames; i++)
                        {
                            mix[i] += data[pos] * gain;
                            pos++;
                            if (pos >= len) pos = 0;
                        }
                    }
                    m.Pos = pos;
                }

                for (int v = SfxVoices.Count - 1; v >= 0; v--)
                {
                    Voice voice = SfxVoices[v];
                    float[] data = voice.Data;
                    int len = data.Length;
                    int pos = voice.Pos;
                    double gain = voice.Gain;
                    for (int i = 0; i < frames && pos < len; i++)
                    {
                        mix[i] += data[pos] * gain;
                        pos++;
                    }
                    voice.Pos = pos;
                    if (pos >= len) SfxVoices.RemoveAt(v);
                }
            }

            for (int i = 0; i < frames; i++)
            {
                double s = mix[i];
                if (s > 1.0) s = 1.0;
                else if (s < -1.0) s = -1.0;
                short sample = (short)Math.Round(s * 32000.0);
                byte lo = (byte)(sample & 0xFF);
                byte hi = (byte)((sample >> 8) & 0xFF);
                int offset = i * 4;
                scratch[offset] = lo;
                scratch[offset + 1] = hi;
                scratch[offset + 2] = lo;
                scratch[offset + 3] = hi;
            }

            Marshal.Copy(scratch, 0, dataPtr, byteLength);
        }

        private static void LoadAllWavs(string audioDir)
        {
            if (!Directory.Exists(audioDir)) return;
            string[] files = Directory.GetFiles(audioDir, "*.wav");
            Array.Sort(files, StringComparer.Ordinal);
            foreach (string file in files)
            {
                try
                {
                    float[] data = LoadWavMono(file);
                    if (data != null && data.Length > 0)
                    {
                        string key = Path.GetFileNameWithoutExtension(file);
                        Sounds[key] = data;
                    }
                }
                catch (Exception)
                {
                    // Битый или неподдерживаемый файл просто пропускаем.
                }
            }
        }

        private static ushort ReadU16(byte[] bytes, int offset)
        {
            return (ushort)(bytes[offset] | (bytes[offset + 1] << 8));
        }

        private static uint ReadU32(byte[] bytes, int offset)
        {
            return (uint)(bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24));
        }

        private static string ReadId(byte[] bytes, int offset)
        {
            return new string(new[] { (char)bytes[offset], (char)bytes[offset + 1], (char)bytes[offset + 2], (char)bytes[offset + 3] });
        }

        private static float[] LoadWavMono(string path)
        {
            byte[] bytes = File.ReadAllBytes(path);
            if (bytes.Length < 44) return null;
            if (ReadId(bytes, 0) != "RIFF" || ReadId(bytes, 8) != "WAVE") return null;

            int formatTag = 0;
            int channels = 0;
            int sampleRate = 0;
            int bits = 0;
            int dataOffset = -1;
            int dataSize = 0;

            int pos = 12;
            while (pos + 8 <= bytes.Length)
            {
                string id = ReadId(bytes, pos);
                uint size = ReadU32(bytes, pos + 4);
                int body = pos + 8;
                if (id == "fmt " && body + 16 <= bytes.Length)
                {
                    formatTag = ReadU16(bytes, body);
                    channels = ReadU16(bytes, body + 2);
                    sampleRate = (int)ReadU32(bytes, body + 4);
                    bits = ReadU16(bytes, body + 14);
                }
                else if (id == "data")
                {
                    dataOffset = body;
                    dataSize = (int)Math.Min(size, (uint)Math.Max(0, bytes.Length - body));
                    break;
                }
                pos = body + (int)size + ((int)size & 1);
            }

            if (formatTag != 1 || bits != 16 || channels < 1 || channels > 2 || sampleRate <= 0 || dataOffset < 0 || dataSize <= 0)
            {
                return null;
            }

            int frameBytes = channels * 2;
            int frameCount = dataSize / frameBytes;
            float[] mono = new float[frameCount];
            for (int i = 0; i < frameCount; i++)
            {
                int offset = dataOffset + i * frameBytes;
                double sum = 0;
                for (int c = 0; c < channels; c++)
                {
                    short sample = (short)(bytes[offset + c * 2] | (bytes[offset + c * 2 + 1] << 8));
                    sum += sample / 32768.0;
                }
                mono[i] = (float)(sum / channels);
            }

            if (sampleRate == SampleRate) return mono;

            double ratio = (double)sampleRate / SampleRate;
            int outCount = (int)Math.Floor(frameCount / ratio);
            if (outCount <= 0) return null;
            float[] resampled = new float[outCount];
            for (int i = 0; i < outCount; i++)
            {
                double src = i * ratio;
                int i0 = (int)Math.Floor(src);
                int i1 = Math.Min(frameCount - 1, i0 + 1);
                double frac = src - i0;
                resampled[i] = (float)(mono[i0] * (1 - frac) + mono[i1] * frac);
            }
            return resampled;
        }
    }
}
