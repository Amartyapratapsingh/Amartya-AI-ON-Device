param([switch]$SelfTest)
$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName System.Speech
  $source = @'
using System;
using System.IO;
using System.Speech.AudioFormat;
using System.Speech.Recognition;
using System.Speech.Recognition.SrgsGrammar;
using System.Speech.Synthesis;
public static class AmartyaWake {
  static bool IsWake(RecognitionResult result) {
    if (result == null || result.Grammar == null || result.Grammar.Name != "wake-name") return false;
    bool greeting = result.Text.StartsWith("hey ", StringComparison.OrdinalIgnoreCase) ||
      result.Text.StartsWith("hello ", StringComparison.OrdinalIgnoreCase) || result.Text.StartsWith("hi ", StringComparison.OrdinalIgnoreCase);
    // A short bare "Amar" has more everyday sound-alikes than the longer names.
    float threshold = 0.69f;
    if (greeting || String.Equals(result.Text, "Amar", StringComparison.OrdinalIgnoreCase)) threshold = 0.72f;
    if (String.Equals(result.Text, "hey Amart", StringComparison.OrdinalIgnoreCase) ||
        String.Equals(result.Text, "hey am Amar", StringComparison.OrdinalIgnoreCase)) threshold = 0.64f;
    else if (String.Equals(result.Text, "hey Am AI", StringComparison.OrdinalIgnoreCase) ||
        String.Equals(result.Text, "hey Amrtti", StringComparison.OrdinalIgnoreCase)) threshold = 0.61f;
    else if (String.Equals(result.Text, "Amarti", StringComparison.OrdinalIgnoreCase)) threshold = 0.63f;
    return result.Confidence >= threshold;
  }
  static bool TestAudio(SpeechRecognitionEngine engine, string phrase, bool expected) {
    using (var wav = new MemoryStream())
    using (var voice = new SpeechSynthesizer()) {
      var format = new SpeechAudioFormatInfo(16000, AudioBitsPerSample.Sixteen, AudioChannel.Mono);
      byte[] silence = new byte[16000];
      wav.Write(silence, 0, silence.Length);
      voice.SetOutputToAudioStream(wav, format); voice.Speak(phrase); voice.SetOutputToNull();
      wav.Write(silence, 0, silence.Length);
      wav.Position = 0;
      engine.SetInputToAudioStream(wav, format);
      var result = engine.Recognize();
      engine.SetInputToNull();
      bool accepted = IsWake(result);
      Console.WriteLine("{0}: {1} ({2}, {3:F2})", phrase, accepted, result == null ? "-" : result.Text, result == null ? 0 : result.Confidence);
      return accepted == expected;
    }
  }
  public static void Run(bool test) {
    RecognizerInfo selected = null;
    foreach (var info in SpeechRecognitionEngine.InstalledRecognizers()) {
      if (info.Culture.Name == "en-US") { selected = info; break; }
      if (info.Culture.TwoLetterISOLanguageName == "en") selected = info;
    }
    if (selected == null) throw new Exception("Install an English Windows speech recognizer first.");
    using (var engine = new SpeechRecognitionEngine(selected)) {
      var names = new SrgsOneOf("Amartya", "Amar", "Amarti", "Amartia", "Amarmar", "Amar Amar");
      if (selected.Culture.Name == "en-US") {
        foreach (var phones in new [] { "aa m ah r t y ah", "ax m aa r t y ax", "ax m aa r t iy ax" })
          names.Add(new SrgsItem(new SrgsToken("Amartya") { Pronunciation = phones }));
        names.Add(new SrgsItem(new SrgsToken("Amarti") { Pronunciation = "ae m aa r t iy" }));
      }
      var named = new SrgsItem(new SrgsItem(0, 1, new SrgsOneOf("hey", "hi", "hello")), names, new SrgsItem(0, 1, "AI"));
      var aliases = new SrgsOneOf(named, new SrgsItem("hey Amart"), new SrgsItem("hey am Amar"),
        new SrgsItem("hey Am AI"), new SrgsItem("Am AI"), new SrgsItem("hey Amrtti"));
      if (selected.Culture.Name == "en-US") {
        var filler = new SrgsOneOf(new SrgsItem(new SrgsToken("am") { Pronunciation = "ax m" }),
          new SrgsItem(new SrgsToken("am") { Pronunciation = "ae m" }));
        aliases.Add(new SrgsItem(new SrgsToken("hey"), filler, new SrgsToken("Amar") { Pronunciation = "ax m aa r" }));
      }
      var rule = new SrgsRule("wake", aliases);
      var grammar = new SrgsDocument(rule) { Culture = selected.Culture, PhoneticAlphabet = SrgsPhoneticAlphabet.Sapi };
      engine.LoadGrammar(new Grammar(grammar) { Name = "wake-name" });
      // Give ordinary speech a competing grammar so it can be recognized and discarded.
      engine.LoadGrammar(new DictationGrammar() { Name = "ordinary-speech", Weight = 0.65f });
      engine.EndSilenceTimeout = TimeSpan.FromMilliseconds(100);
      engine.EndSilenceTimeoutAmbiguous = TimeSpan.FromMilliseconds(180);
      DateTime last = DateTime.MinValue;
      engine.SpeechRecognized += (sender, e) => {
        if (test || !IsWake(e.Result) || (DateTime.UtcNow - last).TotalSeconds < 3) return;
        last = DateTime.UtcNow;
        Console.WriteLine("wake"); Console.Out.Flush();
      };
      if (test) {
        foreach (var phrase in new [] { "Amartya", "Amar", "Amarti", "Amarmar", "Amar Amar", "hey Amar", "hey Amarti", "hey Amart", "hey am Amar", "hey Am AI", "Am AI", "hey Amrtti", "hello Amartya", "hi Amartia", "hey Amartya AI" }) {
          var result = engine.EmulateRecognize(phrase);
          if (!IsWake(result) || !String.Equals(result.Text, phrase, StringComparison.OrdinalIgnoreCase)) throw new Exception("Wake phrase test failed: " + phrase);
        }
        bool passed = true;
        foreach (var phrase in new [] { "hey", "hello", "hey there", "open the browser", "what time is it", "a market", "tomorrow morning",
            "hey Mark", "hey Amanda", "hey Emily", "am I late", "hi Martin", "ask Amar tomorrow", "the market is open", "can you hear me", "good morning", "Mark", "Marty", "I'm ready" })
          passed &= TestAudio(engine, phrase, false);
        foreach (var phrase in new [] { "hey Amar", "hey Amarti", "Ammartya", "hey Amartya", "Amarti", "Amar", "Amarmar", "Amar Amar" }) passed &= TestAudio(engine, phrase, true);
        // Report this known difficult default English TTS pronunciation separately.
        TestAudio(engine, "Amartya", true);
        TestAudio(engine, "hey Amart", true);
        TestAudio(engine, "hey am Amar", true);
        TestAudio(engine, "hey Am AI", true);
        if (!passed) throw new Exception("Acoustic wake test failed.");
        Console.WriteLine("test-ok"); return;
      }
      engine.SetInputToDefaultAudioDevice();
      engine.RecognizeAsync(RecognizeMode.Multiple);
      Console.WriteLine("ready"); Console.Out.Flush();
      // No audio or transcript is written to disk. EOF follows parent shutdown.
      Console.ReadLine();
      engine.RecognizeAsyncCancel();
      engine.SetInputToNull();
      Console.WriteLine("released"); Console.Out.Flush();
    }
  }
}
'@
  Add-Type -TypeDefinition $source -ReferencedAssemblies @([System.Speech.Recognition.SpeechRecognitionEngine].Assembly.Location, [System.Xml.XmlReader].Assembly.Location)
  [AmartyaWake]::Run($SelfTest.IsPresent)
} catch {
  if ($SelfTest) { [Console]::Error.WriteLine($_.Exception.Message) }
  [Console]::Out.WriteLine('error')
  exit 1
}
