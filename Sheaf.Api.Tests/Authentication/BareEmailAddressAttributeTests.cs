using Sheaf.Email;

namespace Sheaf.Api.Tests.Authentication;

/// <summary>
/// README "Accounts and email verification": account and invitation addresses must be bare, so the address that is
/// validated and kept unique is the one mail is delivered to.
/// </summary>
public class BareEmailAddressAttributeTests
{
    [Test]
    [Arguments("ada@example.org")]
    [Arguments("o'brien+church@example.org")]
    [Arguments(" ada@example.org ")]
    public async Task IsValid_BareAddress_True(string address)
    {
        bool valid = new BareEmailAddressAttribute().IsValid(address);

        await Assert.That(valid).IsTrue();
    }

    [Test]
    [Arguments("Ada <ada@example.org>")]
    [Arguments("<ada@example.org>")]
    [Arguments("\"Ada\" <ada@example.org>")]
    [Arguments("ada@example.org (Ada)")]
    [Arguments("ada@example.org, eve@example.org")]
    public async Task IsValid_AddressWithDisplayNameCommentOrSecondAddress_False(string address)
    {
        bool valid = new BareEmailAddressAttribute().IsValid(address);

        await Assert.That(valid).IsFalse();
    }
}
