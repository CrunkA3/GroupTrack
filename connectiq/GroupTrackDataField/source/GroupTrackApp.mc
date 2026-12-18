using Toybox.Application;
using Toybox.WatchUi;

class GroupTrackApp extends Application.AppBase {
    function initialize() {
        AppBase.initialize();
    }

    function getInitialView() {
        return [ new GroupTrackField() ];
    }
}
