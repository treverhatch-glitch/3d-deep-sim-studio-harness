#if UNITY_EDITOR
/// <summary>
/// One check of the project that needs an editor. Implement it in any editor assembly that references
/// StudioValidators.Editor, with a constructor that takes nothing: StudioValidatorRegistry finds it by its type.
/// Id: lower case letters, digits, dots and dashes, unique in the project, written as a plain string.
/// </summary>
public interface IStudioValidator
{
    string Id { get; }
    ValidatorResult Run(ValidatorContext ctx);
}
#endif
