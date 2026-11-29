using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Diagnostics.HealthChecks;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Options;

using Sheaf.Data;
using Sheaf.Data.Security;
using Sheaf.Data.Tenancy;

namespace Sheaf.Api.Tests;

public class HealthEndpointTests : InMemoryApiTest
{
    [Test]
    public async Task Health_NoHealthPortConfigured_ReturnsOk()
    {
        using HttpClient client = CreateClient();

        using HttpResponseMessage response = await client.GetAsync("/health");

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.OK);
    }

    [Test]
    public async Task HealthChecks_Database_InHealthNotAliveAndBounded()
    {
        // /health (the startup probe) checks the database; /alive (liveness, readiness) doesn't, so a database outage
        // doesn't restart a running app. The check is bounded so it can't outlast the probe while EF retries.
        HealthCheckServiceOptions options = Factory.Services.GetRequiredService<IOptions<HealthCheckServiceOptions>>().Value;

        HealthCheckRegistration? database = options.Registrations.SingleOrDefault(r => r.Name == DatabaseDiagnostics.HealthCheckName);

        await Assert.That(database).IsNotNull();
        await Assert.That(database?.Tags.Contains("live")).IsFalse();
        await Assert.That(database?.Timeout).IsEqualTo(DatabaseDiagnostics.HealthCheckTimeout);
    }

    [Test]
    [Arguments("/health")]
    [Arguments("/alive")]
    public async Task HealthEndpoints_HealthPortConfiguredRequestOnAnotherPort_AnswersLikeAnUnmappedPath(string path)
    {
        await using HealthPortApiFactory factory = new();
        using HttpClient client = factory.CreateClient(new() { AllowAutoRedirect = false });

        using HttpResponseMessage response = await client.GetAsync(path);
        using HttpResponseMessage unmapped = await client.GetAsync("/no-such-path");

        await Assert.That(response.StatusCode).IsNotEqualTo(HttpStatusCode.OK);
        await Assert.That(response.StatusCode).IsEqualTo(unmapped.StatusCode);
    }

    [Test]
    [Arguments("/health")]
    [Arguments("/alive")]
    public async Task HealthEndpoints_HealthPortConfiguredRequestOnHealthPort_ReturnsOk(string path)
    {
        await using HealthPortApiFactory factory = new();
        using HttpClient client = factory.CreateClient();
        client.DefaultRequestHeaders.Add(HealthPortApiFactory.LocalPortHeader, HealthPortApiFactory.HealthPort);

        using HttpResponseMessage response = await client.GetAsync(path);

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.OK);
    }

    /// <summary>
    /// Configures HEALTH_PORT as Infra does, on an in-memory database. TestServer has no listening port, so a test-only
    /// header stands in for the port the connection arrived on.
    /// </summary>
    private sealed class HealthPortApiFactory : ApiWebApplicationFactory
    {
        public const string HealthPort = "8081";
        public const string LocalPortHeader = "X-Test-Local-Port";
        private readonly string _database = Guid.NewGuid().ToString("N");

        protected override void ConfigureWebHost(IWebHostBuilder builder)
        {
            base.ConfigureWebHost(builder);
            // Outside the test harness the startup configuration isn't applied for us (see ProductionApiFactory).
            ConfigurationBuilder configuration = new();
            ConfigureStartupConfiguration(configuration);
            foreach (KeyValuePair<string, string?> setting in configuration.Build().AsEnumerable())
            {
                builder.UseSetting(setting.Key, setting.Value);
            }
            builder.UseSetting(Microsoft.Extensions.Hosting.Extensions.HealthPortKey, HealthPort);
            builder.ConfigureServices(services =>
            {
                services.RemoveAll<DbContextOptions<ApplicationDbContext>>();
                services.RemoveAll<IDbContextOptionsConfiguration<ApplicationDbContext>>();
                services.AddDbContext<ApplicationDbContext>(options => options.UseInMemoryDatabase(_database)
                    .UseMultiTenancy().UseMembershipSecurity());
                services.AddTransient<IStartupFilter, LocalPortFromHeader>();
            });
        }

        private sealed class LocalPortFromHeader : IStartupFilter
        {
            public Action<IApplicationBuilder> Configure(Action<IApplicationBuilder> next) => app =>
            {
                app.Use((context, nextMiddleware) =>
                {
                    if (int.TryParse(context.Request.Headers[LocalPortHeader], out int port))
                    {
                        context.Connection.LocalPort = port;
                    }
                    return nextMiddleware(context);
                });
                next(app);
            };
        }
    }
}
