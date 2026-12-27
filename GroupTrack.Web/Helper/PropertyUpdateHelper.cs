using System.ComponentModel.DataAnnotations;
using System.Linq.Expressions;
using System.Reflection;
using GroupTrack.Web.Data;
using GroupTrack.Web.Validation;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Query;
using Microsoft.FluentUI.AspNetCore.Components;

namespace GroupTrack.Web.Helper;

public static class PropertyUpdateHelper
{
    public static async Task<bool> UpdatePropertyAsync<TEntity, TDbEntity, TValue>(
        this ApplicationDbContext dbContext,
        TEntity entity,
        TValue value,
        Expression<Func<TEntity, TValue?>> inputPropertyExpression,
        Expression<Func<TDbEntity, TValue>> dbPropertyExpression,
        Expression<Func<TDbEntity, bool>> filter,
        FluentValidationResult validationResult)
        where TEntity : class
        where TDbEntity : class
    {
        if (inputPropertyExpression.Body is not MemberExpression
            {
                Member: PropertyInfo propertyInfo
            })
        {
            throw new ArgumentException(
                "Es muss eine direkte Property angegeben werden, z. B. x => x.Name.",
                nameof(inputPropertyExpression));
        }


        var validationResults = new List<ValidationResult>();

        var isValid = await Validator.TryValidatePropertyAsync(
            value,
            new ValidationContext(entity)
            {
                MemberName = propertyInfo.Name
            },
            validationResults);

        if (!isValid)
        {
            validationResult.SetValidationResult(
                validationResults.Select(x => x.ErrorMessage!),
                MessageState.Error);

            return false;
        }

        // Entspricht: entity.Name = value;
        propertyInfo.SetValue(entity, value);

        validationResult.ResetValidationResult();

        // Entspricht: setters.SetProperty(x => x.Name, value)
        var affectedRows = await dbContext.Set<TDbEntity>()
            .Where(filter)
            .ExecuteUpdateAsync(setters =>
                setters.SetProperty(dbPropertyExpression, value));

        if (affectedRows == 0)
        {
            validationResult.SetValidationResult(["Update failed"], MessageState.Error);
            return false;
        }

        return true;
    }
}