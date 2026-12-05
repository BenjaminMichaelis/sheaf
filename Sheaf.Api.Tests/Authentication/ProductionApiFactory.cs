using Azure.Core;

using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;

namespace Sheaf.Api.Tests.Authentication;

/// <summary>
/// Starts the API as a deployed environment would. Settings left null are missing, so startup checks can be tested.
/// </summary>
internal sealed class ProductionApiFactory(
    string environment = "Production",
    string? keyIdentifier = null,
    string? mailHost = "smtp.example",
    bool mailTls = true,
    string? webAppUrl = "https://client.example") : ApiWebApplicationFactory
{
    private readonly StartupFailureLog _startupFailures = new();

    public TokenCredential? CredentialUsedByKeyResolver { get; private set; }

    /// <summary>
    /// Starts the API expecting it to fail, and returns why. When the host fails to start, the app disposes it while the
    /// test host may still be resolving services from it, so <see cref="WebApplicationFactory{TEntryPoint}.CreateClient()"/>
    /// can throw <see cref="ObjectDisposedException"/> instead; the failure the host logged before disposing is the real one.
    /// </summary>
    public Exception StartupFailure()
    {
        try
        {
            CreateClient();
        }
        catch (Exception thrown)
        {
            return _startupFailures.Logged ?? thrown;
        }

        throw new InvalidOperationException("The API started.");
    }

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        base.ConfigureWebHost(builder);
        ConfigurationBuilder configuration = new();
        ConfigureStartupConfiguration(configuration);
        foreach (KeyValuePair<string, string?> setting in configuration.Build().AsEnumerable())
        {
            builder.UseSetting(setting.Key, setting.Value);
        }

        builder.UseEnvironment(environment);
        builder.ConfigureTestServices(services => services.AddSingleton<ILoggerProvider>(_startupFailures));
        if (keyIdentifier is not null)
        {
            builder.ConfigureTestServices(services =>
            {
                services.RemoveAll<IHostedService>();
                ServiceDescriptor registration = services.Single(service => service.ServiceType == typeof(TokenCredential));
                Func<IServiceProvider, object> credentialFactory = registration.ImplementationFactory
                    ?? throw new InvalidOperationException("The registered credential factory is missing.");
                services.Replace(ServiceDescriptor.Singleton<TokenCredential>(provider =>
                {
                    TokenCredential credential = (TokenCredential)credentialFactory(provider);
                    CredentialUsedByKeyResolver = credential;
                    return credential;
                }));
            });
        }
    }

    protected override void ConfigureStartupConfiguration(IConfigurationBuilder configurationBuilder)
    {
        base.ConfigureStartupConfiguration(configurationBuilder);
        configurationBuilder.AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["AllowedOrigins:0"] = "https://client.example",
            ["DataProtection:KeyVaultKeyIdentifier"] = keyIdentifier,
            ["Email:Smtp:Host"] = mailHost,
            ["Email:Smtp:EnableSsl"] = mailTls ? "true" : "false",
            ["Email:From"] = "Sheaf <no-reply@example.com>",
            ["Email:WebAppUrl"] = webAppUrl
        });
    }

    /// <summary>Keeps the exception the host logs when it fails to start.</summary>
    private sealed class StartupFailureLog : ILoggerProvider, ILogger
    {
        private const string HostCategory = "Microsoft.Extensions.Hosting.Internal.Host";
        private Exception? _logged;

        public Exception? Logged => Volatile.Read(ref _logged);

        public ILogger CreateLogger(string categoryName) => categoryName == HostCategory ? this : NullLogger.Instance;

        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel) => logLevel >= LogLevel.Error;

        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter)
        {
            if (IsEnabled(logLevel) && exception is not null)
            {
                Interlocked.CompareExchange(ref _logged, exception, null);
            }
        }

        public void Dispose()
        {
        }
    }
}
