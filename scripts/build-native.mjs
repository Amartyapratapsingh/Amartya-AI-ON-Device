import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
const result = spawnSync('dotnet', ['build', 'native/WindowsBridge.csproj', '-c', 'Release', '-o', 'native/bin', '--configfile', 'native/NuGet.Config'], {
  stdio: 'inherit', env: { ...process.env, DOTNET_CLI_HOME: resolve('.local/dotnet'), NUGET_PACKAGES: resolve('.local/nuget'), DOTNET_CLI_TELEMETRY_OPTOUT: '1' },
})
if (result.error) console.error(result.error.message)
process.exitCode = result.status ?? 1
