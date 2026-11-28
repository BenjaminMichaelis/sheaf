using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Time.Testing;

using Sheaf.Data;
using Sheaf.Data.Security;
using Sheaf.Data.Tenancy;

using TUnit.AspNetCore;

namespace Sheaf.Api.Tests;

/// <summary>
/// API tests against a fresh in-memory database and a clock the test moves. For behavior that depends on SQL Server
/// (constraints, column sizes, query translation), derive from <see cref="ChurchApiTestBase"/> instead.
/// </summary>
public abstract class InMemoryApiTest : WebApplicationTest<ApiWebApplicationFactory, Program>
{
    protected FakeTimeProvider Time { get; } = TestClock.Create();

    protected override void ConfigureTestServices(IServiceCollection services)
    {
        string database = Guid.NewGuid().ToString("N");
        services.RemoveAll<DbContextOptions<ApplicationDbContext>>();
        services.RemoveAll<IDbContextOptionsConfiguration<ApplicationDbContext>>();
        services.AddDbContext<ApplicationDbContext>(options => options.UseInMemoryDatabase(database)
            .UseMultiTenancy().UseMembershipSecurity());
        services.AddSingleton<TimeProvider>(Time);
    }

    protected HttpClient CreateClient() => Factory.CreateDefaultClient(new Uri("https://localhost"));

    protected async Task InScopeAsync(Func<IServiceProvider, Task> action)
    {
        await using AsyncServiceScope scope = Factory.Services.CreateAsyncScope();
        await action(scope.ServiceProvider);
    }
}
