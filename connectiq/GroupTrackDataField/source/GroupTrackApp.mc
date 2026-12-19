using Toybox.Application;
using Toybox.WatchUi;

import Toybox.Application;
import Toybox.Lang;
import Toybox.WatchUi;

class GroupTrackApp extends Application.AppBase {
    function initialize() {
        AppBase.initialize();
    }

    function getInitialView() {
        return [ new GroupTrackField() ];
    }
}
