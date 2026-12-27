using Microsoft.FluentUI.AspNetCore.Components;

namespace GroupTrack.Web.Validation;

public class FluentValidationResult
{
    public string Message { get; set; } = string.Empty;
    public bool DisplayMessage => !string.IsNullOrEmpty(Message);

    public bool DisplayCondition(IFluentField fluentField)
    {
        return DisplayMessage;
    }

    public MessageState MessageState { get; set; } = MessageState.Error;


    /// <summary>
    /// Resets the validation result to its default state, clearing any messages and setting the message state to Error.
    /// </summary>
    public void ResetValidationResult()
    {
        Message = string.Empty;
        MessageState = MessageState.Error;
    }



    /// <summary>
    /// Set the validation result with a message and message state.
    /// </summary>
    /// <param name="message">The validation message(s) to set.</param>
    /// <param name="messageState">The state of the message.</param>
    public void SetValidationResult(IEnumerable<string> message, MessageState messageState)
    {
        Message = string.Join(". ", message);
        MessageState = messageState;
    }
}
