using Toybox.Activity;
using Toybox.Application;
using Toybox.Communications;
using Toybox.System;
using Toybox.WatchUi;

import Toybox.Communications;
import Toybox.Lang;
import Toybox.WatchUi;

class GroupTrackField extends WatchUi.SimpleDataField {
    private var _lastRequestAt = 0;
    private var _requestPending = false;
    private var _lastRequestSucceeded = false;

    function initialize() {
        SimpleDataField.initialize();
        label = "GroupTrack";
    }

    function compute(info as Activity.Info) {
        if (info.timerState != Activity.TIMER_STATE_ON) {
            return "GT paused";
        }

        if (info.currentLocation == null) {
            return "GPS...";
        }

        var endpoint = Application.Properties.getValue("endpoint");
        var token = Application.Properties.getValue("token");
        if (
            endpoint == null ||
            endpoint == "" ||
            token == null ||
            token == ""
        ) {
            return "GT setup";
        }

        if (info.timerState != Activity.TIMER_STATE_ON) {
            return "GT paused";
        }

        var coordinates = info.currentLocation.toDegrees();
        var now = System.getTimer();
        if (!_requestPending || now - _lastRequestAt >= 60000) {
            if (_lastRequestAt == 0 || now - _lastRequestAt >= 30000) {
                _lastRequestAt = now;
                _requestPending = true;
                sendPosition(endpoint, token, coordinates[1], coordinates[0]);
            }
        }

        return coordinates[1] + (_lastRequestSucceeded ? " GT OK" : " GT live");
    }

    private function sendPosition(
        endpoint,
        token,
        longitude,
        latitude
    ) as Void {
        try {
            Communications.makeWebRequest(
                endpoint,
                { "longitude" => longitude, "latitude" => latitude },
                {
                    :method => Communications.HTTP_REQUEST_METHOD_POST,
                    :headers => {
                        "Content-Type" => "application/json",
                        "Authorization" => "Bearer " + token,
                    },
                },
                method(:onResponse)
            );
        } catch (error) {
            _requestPending = false;
            _lastRequestSucceeded = false;
        }
    }

    //! Receive the data from the web request
    //! @param responseCode The server response code
    //! @param data Content from a successful request
    function onResponse(
        responseCode as Number,
        data as Dictionary or String or Null
    ) as Void {
        _requestPending = false;
        _lastRequestSucceeded = responseCode == 200;
    }
}
